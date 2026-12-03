import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type BatchSnapshot, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as Batch from "../../../src/tscircuit/batch/Batch.ts";
import * as DeviceAgents from "../../../src/tscircuit/batch/DeviceAgents.ts";
import { PLACEHOLDER_MARKER } from "../../../src/tscircuit/batch/DeviceCatalog.ts";

interface AgentTurnSeen {
  readonly kind: "start" | "followUp";
  readonly thread: string;
  readonly model: string;
  readonly prompt: string;
}

/**
 * Stands in for the threads device agents run in. A turn does whatever `act` says, which is
 * where a test edits the project's files as an agent would.
 */
class StandInAgents extends Context.Service<
  StandInAgents,
  {
    readonly turns: Array<AgentTurnSeen>;
    readonly stopped: Array<string>;
    /** Each thread whose agent was let go, with how many turns had been started by then. */
    readonly released: Array<string>;
    readonly notices: Array<{ readonly text: string; readonly outcome: string }>;
    act: (turn: AgentTurnSeen) => Effect.Effect<DeviceAgents.AgentTurnResult>;
    /** What a turn's agent is said to be doing while it goes on. */
    activity: (turn: AgentTurnSeen | undefined) => string | null;
  }
>()("t3/tests/tscircuit/batch/Batch.test/StandInAgents") {}

const CHAT = ThreadId.make("thread:chat");
const completed = Effect.succeed({ status: "completed", summary: "Done." } as const);

const layerStandInAgents = Layer.effect(
  DeviceAgents.DeviceAgents,
  Effect.gen(function* () {
    const standIn = yield* StandInAgents;
    const seen = new Map<string, AgentTurnSeen>();
    const record = (kind: AgentTurnSeen["kind"], thread: string, model: string, prompt: string) => {
      const turn = { kind, thread, model, prompt };
      standIn.turns.push(turn);
      const runId = `run:${standIn.turns.length}`;
      seen.set(runId, turn);
      return { threadId: ThreadId.make(thread), runId: RunId.make(runId) };
    };
    const startsSoFar = () => standIn.turns.filter((turn) => turn.kind === "start").length;
    return DeviceAgents.DeviceAgents.of({
      describeChat: (threadId) =>
        Effect.succeed(
          threadId === CHAT
            ? {
                threadId,
                projectId: "project:test" as never,
                title: "Batch chat",
                modelSelection: {
                  instanceId: ProviderInstanceId.make("chat"),
                  model: "chat-model",
                },
              }
            : null,
        ),
      start: ({ prompt, modelSelection }) =>
        Effect.sync(() =>
          record("start", `thread:device-${startsSoFar() + 1}`, modelSelection.model, prompt),
        ),
      followUp: ({ threadId, prompt, modelSelection }) =>
        Effect.sync(() => record("followUp", threadId, modelSelection.model, prompt)),
      awaitTurn: ({ turn }) => {
        const found = seen.get(turn.runId);
        return found === undefined ? Effect.die("no such turn") : standIn.act(found);
      },
      activity: (turn) => Effect.sync(() => standIn.activity(seen.get(turn.runId))),
      stop: ({ threadId }) => Effect.sync(() => void standIn.stopped.push(threadId)),
      release: ({ threadId }) =>
        Effect.sync(
          () => void standIn.released.push(`${threadId} after turn ${standIn.turns.length}`),
        ),
      notifyChat: ({ text, outcome }) =>
        Effect.sync(() => void standIn.notices.push({ text, outcome })),
    });
  }),
);

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layerBatch = Batch.layerWithoutAgents.pipe(Layer.provide(layerStandInAgents));
const layerStandIn = Layer.sync(StandInAgents, () => ({
  turns: [],
  stopped: [],
  released: [],
  notices: [],
  act: () => completed,
  activity: () => null,
}));
const layerTest = layerBatch.pipe(Layer.provideMerge(layerStandIn), Layer.provideMerge(platform));

/**
 * Stands in for `tsci build <file> --pcb-png`. A comment in the board file says how the build
 * goes: `// error` leaves a board with an error in it, `// crash` leaves nothing, `// slow` hangs,
 * and `// holes: 4` gives the board four holes.
 */
const FAKE_TSCI = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [command, entry] = process.argv.slice(2);
if (command !== "build") process.exit(64);
const source = fs.readFileSync(entry, "utf8");
const out = path.join("dist", entry.replace(/(\\.board|\\.circuit)?\\.tsx$/, ""));
const finish = () => {
  if (source.includes("// crash")) {
    console.error("SyntaxError: Unexpected token in " + entry);
    process.exit(1);
  }
  const failing = source.includes("// error");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "circuit.json"), JSON.stringify([
    { type: "pcb_board", width: 24, height: 30, num_layers: 2 },
    { type: "source_component", name: "R1" },
    { type: "source_component", name: "LED1" },
    { type: "source_missing_property_warning", message: "No supplier part" },
    ...(failing ? [{ type: "pcb_trace_missing_error", message: "Trace R1 to LED1 has no route" }] : []),
    ...Array.from({ length: Number(/\\/\\/ holes: (\\d+)/.exec(source)?.[1] ?? 0) }, () => ({ type: "pcb_hole" })),
  ]));
  fs.writeFileSync(path.join(out, "pcb.png"), "png");
  process.exit(failing ? 1 : 0);
};
if (source.includes("// slow")) setTimeout(finish, 120000);
else finish();
`;

const board = (comment = "") =>
  `${comment}\nexport default () => <board width="24mm" height="30mm" />;\n`;

/** A batch project, unless `ordinary` leaves out the file that makes it one. */
const makeProject = Effect.fn("test.makeProject")(function* (
  files: Record<string, string>,
  ordinary = false,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tscircuit-batch-" });
  const write = Effect.fn("test.write")(function* (relativePath: string, content: string) {
    const target = path.join(root, relativePath);
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
    yield* fileSystem.writeFileString(target, content);
  });
  yield* write("package.json", "{}");
  if (!ordinary) yield* write("tscircuit.batch.json", "{}");
  yield* write("node_modules/.bin/tsci", FAKE_TSCI);
  yield* fileSystem.chmod(path.join(root, "node_modules/.bin/tsci"), 0o755);
  for (const [relativePath, content] of Object.entries(files)) yield* write(relativePath, content);
  return { root, write };
});

const read = Effect.fn("test.read")(function* (root: string, rescan = true) {
  const batch = yield* Batch.Batch;
  const result = yield* batch.snapshot({ cwd: root, rescan });
  if (result.unchanged) return yield* Effect.die("expected a full snapshot");
  return result.snapshot;
});

const device = (snapshot: BatchSnapshot, id: string) => {
  const found = snapshot.devices.find((candidate) => candidate.id === id);
  if (found === undefined)
    throw new Error(`no device ${id} in ${snapshot.devices.map((d) => d.id)}`);
  return found;
};

const buildAll = Effect.fn("test.buildAll")(function* (root: string) {
  const batch = yield* Batch.Batch;
  const queued = yield* batch.command({
    cwd: root,
    command: { kind: "build", devices: { kind: "all" } },
  });
  yield* batch.awaitBuilds(root);
  return queued;
});

it.layer(layerTest, { excludeTestServices: true })("a project's devices", (it) => {
  it.effect("lists board files as devices, with what the project says about each", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "devices/usb-hub/usb-hub.circuit.tsx": board(),
        "devices/usb-hub/device.json": JSON.stringify({
          title: "Four-port hub",
          description: "USB 2.0, bus powered",
          tags: ["usb-c", "hub"],
          quantity: 5,
        }),
        "devices/usb-hub/brief.md": "A four-port hub.\n",
        "buzzer.circuit.tsx": board(),
        "dial.board.tsx": board(),
        "dial.device.json": JSON.stringify({ tags: ["input"] }),
        "panels/all/all.circuit.tsx": board(),
        "lib/common.tsx": "export const x = 1;\n",
        "node_modules/somebody/else.circuit.tsx": board(),
        "dist/buzzer/old.circuit.tsx": board(),
      });

      const snapshot = yield* read(root);

      expect(snapshot.devices.map((found) => [found.id, found.name, found.kind])).toEqual([
        ["buzzer.circuit.tsx", "buzzer", "device"],
        ["devices/usb-hub/usb-hub.circuit.tsx", "Four-port hub", "device"],
        ["dial.board.tsx", "dial", "device"],
        ["panels/all/all.circuit.tsx", "all", "panel"],
      ]);
      const hub = device(snapshot, "devices/usb-hub/usb-hub.circuit.tsx");
      expect(hub).toMatchObject({
        description: "USB 2.0, bus powered",
        tags: ["usb-c", "hub"],
        quantity: 5,
        hasBrief: true,
        planned: false,
      });
      expect(device(snapshot, "dial.board.tsx").tags).toEqual(["input"]);
      expect(hub.build).toMatchObject({ status: "none", stale: false, image: null });
      expect(snapshot.toolchain).toEqual({ status: "ready", source: "project" });
    }),
  );

  it.effect(
    "leaves an ordinary project alone until it is made a batch project, and stops work when it is one no more",
    () =>
      Effect.gen(function* () {
        const batch = yield* Batch.Batch;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root } = yield* makeProject({ "a.circuit.tsx": board("// slow") }, true);
        const manifest = path.join(root, "tscircuit.batch.json");

        const ordinary = yield* read(root);
        expect(ordinary.enabled).toBe(false);
        expect(ordinary.devices).toEqual([]);
        expect(yield* batch.isBatchProject(root)).toBe(false);
        const refused = yield* Effect.flip(
          batch.command({ cwd: root, command: { kind: "build", devices: { kind: "all" } } }),
        );
        expect(refused.reason).toBe("not_batch_project");

        yield* batch.command({ cwd: root, command: { kind: "setEnabled", enabled: true } });
        expect(yield* batch.isBatchProject(root)).toBe(true);
        const made = yield* read(root);
        expect(made.enabled).toBe(true);
        expect(made.devices.map((device) => device.id)).toEqual(["a.circuit.tsx"]);

        yield* batch.command({ cwd: root, command: { kind: "build", devices: { kind: "all" } } });
        yield* batch.command({ cwd: root, command: { kind: "setEnabled", enabled: false } });
        yield* batch.awaitBuilds(root);
        expect(yield* fileSystem.exists(manifest)).toBe(false);
        expect(yield* fileSystem.exists(path.join(root, "a.circuit.tsx"))).toBe(true);
        expect((yield* read(root)).enabled).toBe(false);
      }),
  );

  it.effect("answers unchanged while nothing a snapshot shows has changed", () =>
    Effect.gen(function* () {
      const { root, write } = yield* makeProject({ "a.circuit.tsx": board() });
      const batch = yield* Batch.Batch;
      const first = yield* read(root);

      const again = yield* batch.snapshot({
        cwd: root,
        rescan: true,
        knownRevision: first.revision,
      });
      expect(again).toEqual({ unchanged: true, revision: first.revision });

      yield* write("b.circuit.tsx", board());
      const after = yield* batch.snapshot({
        cwd: root,
        rescan: true,
        knownRevision: first.revision,
      });
      expect(after.unchanged).toBe(false);
    }),
  );

  it.effect("records how each build went: passed, a board with errors, or no board at all", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "good.circuit.tsx": board(),
        "bad.circuit.tsx": board("// error"),
        "broken.circuit.tsx": board("// crash"),
      });
      yield* read(root);

      const queued = yield* buildAll(root);
      const snapshot = yield* read(root);

      expect(queued).toEqual({ affected: 3, skipped: [] });
      expect(device(snapshot, "good.circuit.tsx").build).toMatchObject({
        status: "passed",
        stale: false,
        errorCount: 0,
        warningCount: 1,
        problems: [],
        failure: null,
        outputDirectory: "dist/good",
        image: "dist/good/pcb.png",
        board: { widthMm: 24, heightMm: 30, layers: 2 },
        componentCount: 2,
      });
      expect(device(snapshot, "bad.circuit.tsx").build).toMatchObject({
        status: "failed",
        errorCount: 1,
        problems: [{ kind: "pcb_trace_missing_error", message: "Trace R1 to LED1 has no route" }],
        failure: null,
      });
      const broken = device(snapshot, "broken.circuit.tsx").build;
      expect(broken).toMatchObject({ status: "failed", errorCount: 0, image: null });
      expect(broken.failure).toContain("SyntaxError: Unexpected token in broken.circuit.tsx");
      expect(snapshot.builds).toMatchObject({ running: 0, queued: 0 });
    }),
  );

  it.effect("skips a build that is current, and calls a device stale once its sources change", () =>
    Effect.gen(function* () {
      const { root, write } = yield* makeProject({
        "a.circuit.tsx": `import { size } from "./lib/size";\n${board()}`,
        "lib/size.ts": "export const size = 1;\n",
        "b.circuit.tsx": board(),
      });
      yield* read(root);
      yield* buildAll(root);

      const again = yield* buildAll(root);
      expect(again.affected).toBe(0);
      expect(again.skipped.map((skip) => skip.reason)).toEqual(["Up to date.", "Up to date."]);

      // A file the board imports is one of its sources.
      yield* write("lib/size.ts", "export const size = 2;\n");
      const edited = yield* read(root);
      expect(device(edited, "a.circuit.tsx").build).toMatchObject({
        status: "passed",
        stale: true,
      });
      expect(device(edited, "b.circuit.tsx").build.stale).toBe(false);

      const batch = yield* Batch.Batch;
      const stale = yield* batch.command({
        cwd: root,
        command: { kind: "build", devices: { kind: "stale" } },
      });
      yield* batch.awaitBuilds(root);
      expect(stale.affected).toBe(1);
      expect(device(yield* read(root), "a.circuit.tsx").build.stale).toBe(false);
    }),
  );

  it.effect("picks up a build made outside the app, and forgets one whose output is deleted", () =>
    Effect.gen(function* () {
      const { root, write } = yield* makeProject({ "a.circuit.tsx": board() });
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(device(yield* read(root), "a.circuit.tsx").build.status).toBe("none");

      yield* write(
        "dist/a/circuit.json",
        JSON.stringify([
          { type: "pcb_board", width: 10, height: 12, num_layers: 4 },
          { type: "pcb_autorouting_error", message: "Could not route" },
        ]),
      );
      const built = device(yield* read(root), "a.circuit.tsx").build;
      expect(built).toMatchObject({
        status: "failed",
        stale: false,
        errorCount: 1,
        image: null,
        board: { widthMm: 10, heightMm: 12, layers: 4 },
      });

      yield* fileSystem.remove(path.join(root, "dist"), { recursive: true });
      expect(device(yield* read(root), "a.circuit.tsx").build.status).toBe("none");
    }),
  );

  it.effect("cancels a build that is waiting and one that is running", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "tscircuit.batch.json": JSON.stringify({ buildConcurrency: 1 }),
        "first.circuit.tsx": board("// slow"),
        "second.circuit.tsx": board("// slow"),
      });
      const batch = yield* Batch.Batch;
      yield* read(root);
      yield* batch.command({ cwd: root, command: { kind: "build", devices: { kind: "all" } } });
      const running = yield* read(root, false);
      expect(running.builds).toEqual({ running: 1, queued: 1, concurrency: 1 });
      expect(device(running, "first.circuit.tsx").build.status).toBe("building");
      expect(device(running, "second.circuit.tsx").build.status).toBe("queued");

      const cancelled = yield* batch.command({
        cwd: root,
        command: { kind: "cancelBuilds", devices: { kind: "all" } },
      });
      yield* batch.awaitBuilds(root);
      const after = yield* read(root, false);

      expect(cancelled.affected).toBe(2);
      expect(device(after, "first.circuit.tsx").build.status).toBe("cancelled");
      expect(device(after, "second.circuit.tsx").build.status).toBe("none");
      expect(after.builds).toMatchObject({ running: 0, queued: 0 });
    }),
  );

  it.effect("creates planned devices with a brief, and does not build what is not designed", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({});
      const batch = yield* Batch.Batch;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const created = yield* batch.command({
        cwd: root,
        command: {
          kind: "createDevices",
          devices: [
            {
              slug: "limit-switch",
              title: "Limit switch",
              tags: ["input"],
              brief: "CH340C + JL010.",
            },
            { slug: "buzzer" },
            { slug: "limit-switch" },
          ],
        },
      });
      const snapshot = yield* read(root);

      expect(created.affected).toBe(2);
      expect(created.skipped).toEqual([
        {
          deviceId: "devices/limit-switch/limit-switch.circuit.tsx",
          reason: "A device with this name already exists.",
        },
      ]);
      expect(device(snapshot, "devices/limit-switch/limit-switch.circuit.tsx")).toMatchObject({
        name: "Limit switch",
        tags: ["input"],
        hasBrief: true,
        planned: true,
      });
      expect(device(snapshot, "devices/buzzer/buzzer.circuit.tsx")).toMatchObject({
        name: "buzzer",
        hasBrief: false,
        planned: true,
      });
      expect(
        yield* fileSystem.readFileString(path.join(root, "devices/limit-switch/brief.md")),
      ).toBe("CH340C + JL010.\n");
      expect(
        yield* fileSystem.readFileString(path.join(root, "devices/buzzer/buzzer.circuit.tsx")),
      ).toContain(PLACEHOLDER_MARKER);

      const built = yield* buildAll(root);
      expect(built.affected).toBe(0);
      expect(built.skipped.map((skip) => skip.reason)).toEqual([
        "Not designed yet: there is no board to build.",
        "Not designed yet: there is no board to build.",
      ]);
    }),
  );

  it.effect("saves a device's details beside it and the project's tiers in its manifest", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "tscircuit.batch.json": JSON.stringify({ buildConcurrency: 2, notes: "kept" }),
        "devices/hub/hub.circuit.tsx": board(),
        "devices/hub/device.json": JSON.stringify({ title: "Hub", quantity: 5, owner: "kept" }),
      });
      const batch = yield* Batch.Batch;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* read(root);

      yield* batch.command({
        cwd: root,
        command: {
          kind: "updateDevice",
          deviceId: "devices/hub/hub.circuit.tsx",
          tags: ["usb-c"],
          quantity: null,
        },
      });
      const tier = {
        id: "fast",
        label: "Fast",
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-haiku",
        maxAttempts: 2,
      };
      yield* batch.command({ cwd: root, command: { kind: "setTiers", tiers: [tier] } });
      const snapshot = yield* read(root);

      expect(device(snapshot, "devices/hub/hub.circuit.tsx")).toMatchObject({
        name: "Hub",
        tags: ["usb-c"],
        quantity: null,
      });
      expect(
        JSON.parse(yield* fileSystem.readFileString(path.join(root, "devices/hub/device.json"))),
      ).toEqual({ title: "Hub", owner: "kept", tags: ["usb-c"] });
      expect(snapshot.tiers).toEqual([tier]);
      expect(snapshot.builds.concurrency).toBe(2);
      expect(
        JSON.parse(yield* fileSystem.readFileString(path.join(root, "tscircuit.batch.json"))),
      ).toEqual({ buildConcurrency: 2, notes: "kept", tiers: [tier] });
    }),
  );
});

const tiers = [
  {
    id: "fast",
    label: "Fast",
    instanceId: ProviderInstanceId.make("codex"),
    model: "small",
    maxAttempts: 2,
  },
  {
    id: "strong",
    label: "Strong",
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "large",
    maxAttempts: 1,
  },
];

/** The stand-in with nothing left over from the test before. */
const freshAgents = Effect.gen(function* () {
  const standIn = yield* StandInAgents;
  standIn.turns.length = 0;
  standIn.stopped.length = 0;
  standIn.released.length = 0;
  standIn.notices.length = 0;
  standIn.act = () => completed;
  standIn.activity = () => null;
  return standIn;
});

const deviceIn = (prompt: string) => /[\w./-]+\.circuit\.tsx/.exec(prompt)?.[0] ?? "";

const sendToAgents = Effect.fn("test.sendToAgents")(function* (
  root: string,
  extra: { readonly ruleId?: string; readonly instructions?: string } = {},
) {
  const batch = yield* Batch.Batch;
  const sent = yield* batch.command({
    cwd: root,
    command: { kind: "dispatch", devices: { kind: "all" }, threadId: CHAT, report: true, ...extra },
  });
  yield* batch.awaitAgents(root);
  return sent;
});

it.layer(layerTest, { excludeTestServices: true })("device agents", (it) => {
  it.effect("design planned devices on the cheapest tier and tell the chat once", () =>
    Effect.gen(function* () {
      const { root, write } = yield* makeProject({
        "tscircuit.batch.json": JSON.stringify({ tiers }),
      });
      const standIn = yield* freshAgents;
      const batch = yield* Batch.Batch;
      yield* batch.command({
        cwd: root,
        command: {
          kind: "createDevices",
          devices: [{ slug: "hub", title: "Hub", brief: "A four-port hub." }, { slug: "dial" }],
        },
      });
      standIn.act = (turn) =>
        write(deviceIn(turn.prompt), board()).pipe(
          Effect.as({ status: "completed", summary: "Designed it." } as const),
          Effect.orDie,
        );

      const sent = yield* sendToAgents(root);

      const snapshot = yield* read(root);
      expect(sent.affected).toBe(2);
      expect(device(snapshot, "devices/hub/hub.circuit.tsx")).toMatchObject({
        planned: false,
        build: { status: "passed" },
        agent: {
          status: "done",
          tierId: "fast",
          attempts: 1,
          purpose: "Design",
          summary: "Designed it.",
        },
      });
      expect(standIn.turns.map((turn) => [turn.kind, turn.model])).toEqual([
        ["start", "small"],
        ["start", "small"],
      ]);
      expect(standIn.turns.find((turn) => deviceIn(turn.prompt).includes("hub"))?.prompt).toContain(
        "devices/hub/brief.md",
      );
      expect(standIn.notices).toHaveLength(1);
      expect(standIn.notices[0]).toMatchObject({ outcome: "completed" });
      expect(standIn.notices[0]?.text).toContain("2 passing of 2");
      expect(snapshot.agents).toMatchObject({ working: 0, queued: 0 });
    }),
  );

  it.effect(
    "move a device that keeps failing up a tier, in a new thread, and stop at the top",
    () =>
      Effect.gen(function* () {
        const { root } = yield* makeProject({
          "tscircuit.batch.json": JSON.stringify({ tiers }),
          "a.circuit.tsx": board("// error"),
        });
        const standIn = yield* freshAgents;

        yield* sendToAgents(root);

        expect(standIn.turns.map((turn) => [turn.kind, turn.model, turn.thread])).toEqual([
          ["start", "small", "thread:device-1"],
          ["followUp", "small", "thread:device-1"],
          ["start", "large", "thread:device-2"],
        ]);
        expect(standIn.turns[1]?.prompt).toContain("Trace R1 to LED1 has no route");
        expect(standIn.turns[2]?.prompt).toContain("What is wrong with it now");
        // A thread keeps its agent between its own turns, and gives it up once it has had its last.
        expect(standIn.released).toEqual([
          "thread:device-1 after turn 2",
          "thread:device-2 after turn 3",
        ]);
        const snapshot = yield* read(root);
        expect(device(snapshot, "a.circuit.tsx").agent).toMatchObject({
          status: "failed",
          tierId: "strong",
          attempts: 3,
          purpose: "Fix build",
          threadId: "thread:device-2",
        });
        expect(device(snapshot, "a.circuit.tsx").agent?.summary).toContain("1 build error");
        // Every turn is on record with its tier, its thread and what was still wrong after it.
        const steps = device(snapshot, "a.circuit.tsx").agent?.steps ?? [];
        expect(steps.map((step) => [step.tierId, step.threadId, step.outcome])).toEqual([
          ["fast", "thread:device-1", "failed"],
          ["fast", "thread:device-1", "failed"],
          ["strong", "thread:device-2", "failed"],
        ]);
        expect(steps.every((step) => step.finishedAt !== null)).toBe(true);
        expect(steps[0]?.problem).toContain("1 build error");
        // The run the device was handed over in is over once its last device is.
        expect(snapshot.agents.run).toMatchObject({
          id: device(snapshot, "a.circuit.tsx").agent?.runId,
        });
        expect(snapshot.agents.run?.finishedAt).not.toBeNull();
        expect(standIn.notices).toHaveLength(1);
        expect(standIn.notices[0]).toMatchObject({ outcome: "failed" });
        expect(standIn.notices[0]?.text).toContain("a.circuit.tsx (Strong, 3 attempts)");
      }),
  );

  it.effect("use the chat's model without tiers, and leave alone what needs nothing", () =>
    Effect.gen(function* () {
      const { root, write } = yield* makeProject({
        "fine.circuit.tsx": board(),
        "broken.circuit.tsx": board("// error"),
        "panels/kit.circuit.tsx": board(),
      });
      const standIn = yield* freshAgents;
      yield* read(root);
      yield* buildAll(root);
      standIn.act = (turn) =>
        write(deviceIn(turn.prompt), board()).pipe(Effect.andThen(completed), Effect.orDie);

      const sent = yield* sendToAgents(root);

      expect(sent.affected).toBe(1);
      expect(sent.skipped.map((skipped) => skipped.deviceId).toSorted()).toEqual([
        "fine.circuit.tsx",
        "panels/kit.circuit.tsx",
      ]);
      expect(standIn.turns.map((turn) => turn.model)).toEqual(["chat-model"]);
      // The build already says what is wrong, so the agent is told and need not find it again.
      expect(standIn.turns[0]?.prompt).toContain("Trace R1 to LED1 has no route");
      const snapshot = yield* read(root);
      expect(device(snapshot, "broken.circuit.tsx")).toMatchObject({
        build: { status: "passed" },
        agent: { status: "done", tierId: null, tierLabel: "Chat model" },
      });
      expect(device(snapshot, "fine.circuit.tsx").agent).toBeNull();
    }),
  );

  it.effect("stop, whether waiting for a turn or in one", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "tscircuit.batch.json": JSON.stringify({ agentConcurrency: 1 }),
        "a.circuit.tsx": board("// error"),
        "b.circuit.tsx": board("// error"),
      });
      const standIn = yield* freshAgents;
      const batch = yield* Batch.Batch;
      const inTurn = yield* Deferred.make<void>();
      standIn.act = () => Deferred.succeed(inTurn, undefined).pipe(Effect.andThen(Effect.never));
      standIn.activity = (turn) => `Editing ${deviceIn(turn?.prompt ?? "")}`;
      yield* batch.command({
        cwd: root,
        command: { kind: "dispatch", devices: { kind: "all" }, threadId: CHAT },
      });
      yield* Deferred.await(inTurn);
      const atWork = yield* read(root, false);
      expect(atWork.agents).toMatchObject({ working: 1, queued: 1, concurrency: 1 });
      expect(atWork.agents.run?.finishedAt).toBeNull();
      // What the agent in a turn is doing shows with it, and goes when the turn does.
      expect(device(atWork, "a.circuit.tsx").agent).toMatchObject({
        steps: [{ outcome: "working" }],
        activity: "Editing a.circuit.tsx",
      });
      expect(device(atWork, "b.circuit.tsx").agent?.activity).toBeNull();

      const stopped = yield* batch.command({
        cwd: root,
        command: { kind: "stopAgents", devices: { kind: "all" } },
      });
      yield* batch.awaitAgents(root);

      expect(stopped.affected).toBe(2);
      const snapshot = yield* read(root, false);
      expect(device(snapshot, "a.circuit.tsx").agent).toMatchObject({
        status: "stopped",
        steps: [{ outcome: "stopped" }],
        activity: null,
      });
      expect(device(snapshot, "b.circuit.tsx").agent).toMatchObject({
        status: "stopped",
        attempts: 0,
        steps: [],
      });
      expect(snapshot.agents.run?.finishedAt).not.toBeNull();
      expect(standIn.stopped).toEqual(["thread:device-1"]);
      expect(standIn.released).toEqual(["thread:device-1 after turn 1"]);
      expect(standIn.turns).toHaveLength(1);
      // Nobody asked for a report, so the chat is not woken.
      expect(standIn.notices).toEqual([]);
    }),
  );

  it.effect("refuse work for a chat that is gone", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({ "a.circuit.tsx": board("// error") });
      const batch = yield* Batch.Batch;

      const error = yield* batch
        .command({
          cwd: root,
          command: {
            kind: "dispatch",
            devices: { kind: "all" },
            threadId: ThreadId.make("thread:deleted"),
          },
        })
        .pipe(Effect.flip);

      expect(error.reason).toBe("not_found");
    }),
  );
});

const HOLES_CHECK = `export default function check(circuitJson: any[]): string[] {
  const holes = circuitJson.filter((element) => element.type === "pcb_hole").length;
  return holes >= 4 ? [] : ["has " + holes + " mounting holes, needs 4"];
}
`;

it.layer(layerTest, { excludeTestServices: true })("a project's rules", (it) => {
  it.effect(
    "are checked against each built board, waived per device, and given to agents to meet",
    () =>
      Effect.gen(function* () {
        const { root, write } = yield* makeProject({
          "a.circuit.tsx": board("// holes: 4"),
          "b.circuit.tsx": board(),
          "notes.circuit.tsx": board(),
          "notes.device.json": JSON.stringify({ tags: ["no-mount"] }),
        });
        const standIn = yield* freshAgents;
        const batch = yield* Batch.Batch;
        yield* read(root);
        const saveRule = (check: string | null) =>
          batch.command({
            cwd: root,
            command: {
              kind: "saveRule",
              id: "mounting-holes",
              title: "Four mounting holes",
              requirement: "Every board has four mounting holes.",
              scope: { kind: "devices", deviceIds: ["a.circuit.tsx", "b.circuit.tsx"] },
              check,
            },
          });
        yield* saveRule(HOLES_CHECK);

        yield* buildAll(root);

        const built = yield* read(root);
        expect(built.rules).toMatchObject([
          {
            id: "mounting-holes",
            title: "Four mounting holes",
            hasCheck: true,
            checkFailure: null,
          },
        ]);
        expect(device(built, "a.circuit.tsx").rules).toEqual([
          { ruleId: "mounting-holes", outcome: "pass", detail: null },
        ]);
        expect(device(built, "b.circuit.tsx").rules).toEqual([
          { ruleId: "mounting-holes", outcome: "fail", detail: "has 0 mounting holes, needs 4" },
        ]);
        // Out of the rule's scope.
        expect(device(built, "notes.circuit.tsx").rules).toEqual([]);

        const waive = (reason: string | null) =>
          batch.command({
            cwd: root,
            command: { kind: "waiveRule", id: "mounting-holes", deviceId: "b.circuit.tsx", reason },
          });
        yield* waive("Too small for holes.");
        expect(device(yield* read(root), "b.circuit.tsx").rules).toEqual([
          { ruleId: "mounting-holes", outcome: "waived", detail: "Too small for holes." },
        ]);
        yield* waive(null);

        standIn.act = (turn) =>
          write(deviceIn(turn.prompt), board("// holes: 4")).pipe(
            Effect.andThen(completed),
            Effect.orDie,
          );
        const sent = yield* sendToAgents(root, { ruleId: "mounting-holes" });

        expect(sent.affected).toBe(1);
        expect(standIn.turns).toHaveLength(1);
        expect(standIn.turns[0]?.prompt).toContain("Every board has four mounting holes.");
        const fixed = yield* read(root);
        expect(device(fixed, "b.circuit.tsx")).toMatchObject({
          agent: { status: "done", purpose: "Rule: Four mounting holes" },
          rules: [{ ruleId: "mounting-holes", outcome: "pass" }],
        });

        // A changed check retires the results of the old one until it has run.
        yield* saveRule(HOLES_CHECK.replace(">= 4", ">= 6"));
        expect(device(yield* read(root), "a.circuit.tsx").rules).toEqual([
          { ruleId: "mounting-holes", outcome: "fail", detail: "has 4 mounting holes, needs 4" },
        ]);

        yield* batch.command({ cwd: root, command: { kind: "deleteRule", id: "mounting-holes" } });
        const removed = yield* read(root);
        expect(removed.rules).toEqual([]);
        expect(device(removed, "a.circuit.tsx").rules).toEqual([]);
      }),
  );

  it.effect("say why a check could not run", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "a.circuit.tsx": board(),
        "rules/broken/requirement.md": "Anything.\n",
        "rules/broken/check.ts": "export const nothing = 1;\n",
      });
      yield* read(root);

      yield* buildAll(root);

      const snapshot = yield* read(root);
      expect(snapshot.rules[0]).toMatchObject({ id: "broken", title: "broken", hasCheck: true });
      expect(snapshot.rules[0]?.checkFailure).toContain("no default export");
      expect(device(snapshot, "a.circuit.tsx").rules).toEqual([]);
    }),
  );
});

it.layer(layerTest, { excludeTestServices: true })("panels", (it) => {
  it.effect("lay built devices out on as many panels as they need, and build them", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "devices/a/a.circuit.tsx": board(),
        "devices/a/device.json": JSON.stringify({ title: "Sensor A" }),
        "devices/b/b.circuit.tsx": board(),
        "devices/planned/planned.circuit.tsx": `${PLACEHOLDER_MARKER}\n${board()}`,
        "named.circuit.tsx": "export const Named = () => <board />;\n",
      });
      const batch = yield* Batch.Batch;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* read(root);
      yield* buildAll(root);
      const savePanel = (items: ReadonlyArray<{ deviceId: string; count: number }>) =>
        batch.command({
          cwd: root,
          command: {
            kind: "savePanel",
            slug: "kit",
            title: "Kit",
            items,
            // Room for three 24 mm boards across and two 30 mm rows.
            maxWidthMm: 100,
            maxHeightMm: 80,
          },
        });

      const saved = yield* savePanel([
        { deviceId: "devices/a/a.circuit.tsx", count: 5 },
        { deviceId: "devices/b/b.circuit.tsx", count: 2 },
        { deviceId: "devices/planned/planned.circuit.tsx", count: 1 },
        { deviceId: "named.circuit.tsx", count: 1 },
      ]);
      yield* batch.awaitBuilds(root);

      expect(saved.affected).toBe(7);
      expect(saved.created).toEqual(["panels/kit.circuit.tsx", "panels/kit-2.circuit.tsx"]);
      expect(saved.skipped.map((skipped) => skipped.deviceId)).toEqual([
        "devices/planned/planned.circuit.tsx",
        "named.circuit.tsx",
      ]);
      const snapshot = yield* read(root);
      expect(device(snapshot, "panels/kit.circuit.tsx")).toMatchObject({
        kind: "panel",
        name: "Kit 1/2",
        build: { status: "passed" },
        panel: {
          boardCount: 6,
          widthMm: 90,
          heightMm: 74,
          items: [
            { deviceId: "devices/a/a.circuit.tsx", count: 5 },
            { deviceId: "devices/b/b.circuit.tsx", count: 1 },
          ],
        },
      });
      expect(device(snapshot, "panels/kit-2.circuit.tsx").panel).toMatchObject({ boardCount: 1 });
      const source = yield* fileSystem.readFileString(path.join(root, "panels/kit.circuit.tsx"));
      expect(source).toContain('import Device1 from "../devices/a/a.circuit"; // Sensor A ×5');
      expect(source).toContain(
        '<subpanel pcbX={-28} pcbY={17} layoutMode="grid"><Device1 /></subpanel>',
      );

      // Saved again smaller, the second sheet of the last time is not left behind.
      yield* savePanel([{ deviceId: "devices/a/a.circuit.tsx", count: 2 }]);
      yield* batch.awaitBuilds(root);
      expect(
        (yield* read(root)).devices
          .filter((found) => found.kind === "panel")
          .map((found) => found.id),
      ).toEqual(["panels/kit.circuit.tsx"]);
    }),
  );

  it.effect("build with the machine to themselves", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "tscircuit.batch.json": JSON.stringify({ buildConcurrency: 4 }),
        "a.circuit.tsx": board(),
        "panels/kit.circuit.tsx": board("// slow"),
      });
      const batch = yield* Batch.Batch;
      yield* read(root);
      const build = (deviceIds: ReadonlyArray<string>) =>
        batch.command({
          cwd: root,
          command: { kind: "build", devices: { kind: "devices", deviceIds }, force: true },
        });

      yield* build(["panels/kit.circuit.tsx"]);
      yield* build(["a.circuit.tsx"]);

      const snapshot = yield* read(root, false);
      expect(snapshot.builds).toMatchObject({ running: 1, queued: 1 });
      expect(device(snapshot, "panels/kit.circuit.tsx").build.status).toBe("building");
      expect(device(snapshot, "a.circuit.tsx").build.status).toBe("queued");
      yield* batch.command({
        cwd: root,
        command: { kind: "cancelBuilds", devices: { kind: "all" } },
      });
    }),
  );

  it.effect("never replace a board somebody wrote under the panel's name", () =>
    Effect.gen(function* () {
      const { root } = yield* makeProject({
        "a.circuit.tsx": board(),
        "panels/kit.circuit.tsx": board("// drawn by hand"),
      });
      const batch = yield* Batch.Batch;
      yield* read(root);
      yield* buildAll(root);

      const error = yield* batch
        .command({
          cwd: root,
          command: {
            kind: "savePanel",
            slug: "kit",
            items: [{ deviceId: "a.circuit.tsx", count: 1 }],
          },
        })
        .pipe(Effect.flip);

      expect(error.reason).toBe("conflict");
    }),
  );
});

it.layer(Layer.provideMerge(layerStandIn, platform), { excludeTestServices: true })(
  "a restarted server",
  (it) => {
    it.effect("remembers each device's last build", () =>
      Effect.gen(function* () {
        const { root } = yield* makeProject({ "a.circuit.tsx": board("// error") });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* Effect.gen(function* () {
          yield* read(root);
          yield* buildAll(root);
        }).pipe(Effect.provide(layerBatch));
        // Reading the output again would notice the render is gone; the saved record does not.
        yield* fileSystem.remove(path.join(root, "dist/a/pcb.png"));

        const restarted = yield* read(root).pipe(Effect.provide(layerBatch));

        expect(device(restarted, "a.circuit.tsx").build).toMatchObject({
          status: "failed",
          stale: false,
          errorCount: 1,
          image: "dist/a/pcb.png",
        });
        expect(restarted.builds).toMatchObject({ running: 0, queued: 0 });
      }),
    );
  },
);
