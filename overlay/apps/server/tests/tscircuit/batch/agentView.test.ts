import { describe, expect, it } from "@effect/vitest";
import { type BatchDevice, type BatchSnapshot, ProviderInstanceId } from "@t3tools/contracts";

import { devicesFor, devicesView, linesFor } from "../../../src/tscircuit/batch/agentView.ts";

const build = (overrides: Partial<BatchDevice["build"]> = {}): BatchDevice["build"] => ({
  status: "passed",
  stale: false,
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  errorCount: 0,
  warningCount: 0,
  problems: [],
  failure: null,
  outputDirectory: "dist/a",
  image: null,
  imageRevision: null,
  board: { widthMm: 24, heightMm: 14.04, layers: 2 },
  componentCount: 5,
  ...overrides,
});

const device = (id: string, overrides: Partial<BatchDevice> = {}): BatchDevice => ({
  id,
  name: id,
  kind: "device",
  description: null,
  tags: [],
  quantity: null,
  hasBrief: true,
  planned: false,
  build: build(),
  agent: null,
  rules: [],
  panel: null,
  ...overrides,
});

const snapshot = (devices: ReadonlyArray<BatchDevice>): BatchSnapshot => ({
  revision: "r1",
  enabled: true,
  devices,
  truncated: false,
  builds: { running: 0, queued: 0, concurrency: 2 },
  agents: { working: 1, queued: 0, concurrency: 4, run: null },
  toolchain: { status: "ready", source: "project" },
  tiers: [
    {
      id: "fast",
      label: "Fast",
      instanceId: ProviderInstanceId.make("codex"),
      model: "small",
      maxAttempts: 2,
    },
  ],
  rules: [
    {
      id: "holes",
      title: "Four mounting holes",
      requirement: "Every board has four mounting holes.",
      scope: { kind: "all" },
      hasCheck: true,
      checkFailure: null,
      waivers: [],
    },
  ],
});

const project = snapshot([
  device("ok.circuit.tsx", { tags: ["sensor"] }),
  device("broken.circuit.tsx", {
    build: build({
      status: "failed",
      errorCount: 3,
      problems: [{ kind: "pcb_trace_error", message: "Trace overlaps a pad" }],
    }),
  }),
  device("holes.circuit.tsx", {
    rules: [{ ruleId: "holes", outcome: "fail", detail: "has 2 holes" }],
  }),
  device("new.circuit.tsx", {
    planned: true,
    hasBrief: false,
    build: build({ status: "none", board: null }),
  }),
  device("busy.circuit.tsx", {
    agent: {
      status: "working",
      runId: "run-1",
      steps: [],
      tierId: "fast",
      tierLabel: "Fast",
      model: "small",
      attempts: 2,
      purpose: "Fix build",
      threadId: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
      summary: null,
      activity: null,
    },
  }),
]);

describe("devicesView", () => {
  it("gives each device one line that says where it stands and what is wrong", () => {
    const view = devicesView(project, { limit: 200, offset: 0 });

    expect(view.total).toBe(5);
    expect(view.counts).toMatchObject({ passing: 1, failing: 2, planned: 1, working: 1 });
    expect(view.devices).toEqual([
      {
        id: "ok.circuit.tsx",
        name: "ok.circuit.tsx",
        kind: "device",
        state: "passing",
        note: "24 × 14 mm, 5 parts",
        tags: ["sensor"],
      },
      {
        id: "broken.circuit.tsx",
        name: "broken.circuit.tsx",
        kind: "device",
        state: "failing",
        note: "3 build errors: Trace overlaps a pad (the rest: dist/a/errors.json)",
      },
      {
        id: "holes.circuit.tsx",
        name: "holes.circuit.tsx",
        kind: "device",
        state: "failing",
        note: 'Rule "Four mounting holes" not met: has 2 holes',
      },
      {
        id: "new.circuit.tsx",
        name: "new.circuit.tsx",
        kind: "device",
        state: "planned",
        note: "No brief yet",
      },
      {
        id: "busy.circuit.tsx",
        name: "busy.circuit.tsx",
        kind: "device",
        state: "working",
        note: "Fix build: working on Fast, attempt 2",
      },
    ]);
    expect(view.rules).toEqual([
      { id: "holes", title: "Four mounting holes", hasCheck: true, failing: 1 },
    ]);
    expect(view.tiers).toEqual([{ id: "fast", label: "Fast", model: "small", maxAttempts: 2 }]);
  });

  it("filters and pages, and says how many more match", () => {
    const view = devicesView(project, { state: "failing", limit: 1, offset: 0 });

    expect(view.devices.map((line) => line.id)).toEqual(["broken.circuit.tsx"]);
    expect(view.more).toBe(1);
    expect(devicesView(project, { tag: "sensor", limit: 10, offset: 0 }).devices).toHaveLength(1);
  });

  it("says when nothing can be built", () => {
    const view = devicesView(
      { ...project, toolchain: { status: "missing", source: null } },
      { limit: 10, offset: 0 },
    );
    expect(view.problem).toContain("tsci was not found");
  });
});

describe("picking devices for a tool", () => {
  it("uses the ids named, else every device a filter picks", () => {
    expect(devicesFor(project, { deviceIds: ["x.circuit.tsx"], state: "failing" })).toEqual([
      "x.circuit.tsx",
    ]);
    expect(devicesFor(project, { state: "failing" })).toEqual([
      "broken.circuit.tsx",
      "holes.circuit.tsx",
    ]);
  });

  it("answers for the devices named, leaving out ids that name nothing", () => {
    expect(
      linesFor(project, ["gone.circuit.tsx", "ok.circuit.tsx"]).map((line) => line.id),
    ).toEqual(["ok.circuit.tsx"]);
  });
});
