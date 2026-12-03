import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  isListedThreadLineage,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { CodexProviderCapabilitiesV2 } from "../../../src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../../../src/orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../../src/orchestration-v2/EffectOutbox.ts";
import * as EventStore from "../../../src/orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../src/orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../../src/orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../../../src/orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../src/persistence/Sqlite.ts";
import * as ServerSettings from "../../../src/serverSettings.ts";
import * as DeviceAgents from "../../../src/tscircuit/batch/DeviceAgents.ts";

const projectId = ProjectId.make("project:batch-agents");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const chatModel = { instanceId, model: "gpt-5.1-codex" };
const cheapModel = { instanceId, model: "gpt-5.1-codex-mini" };
const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Turns here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = DeviceAgents.layer.pipe(
  Layer.provideMerge(
    ThreadManagementService.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerDatabase,
          ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
          EventStore.layer.pipe(Layer.provide(layerDatabase)),
          EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
          ProviderReplayHarness.layerWithRegistry(
            { name: "batch-device-agents" },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            { databaseLayer: layerDatabase, runEffectWorker: false },
          ),
        ),
      ),
      Layer.provideMerge(ServerSettings.layerTest()),
      Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    ),
  ),
  Layer.provide(NodeCrypto.layer),
);

/** A chat on a branch of its own that asks before it runs anything. */
const openChat = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const agents = yield* DeviceAgents.DeviceAgents;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: "Sensor kit",
      modelSelection: chatModel,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      branch: "sensor-kit",
      worktreePath: "/work/sensor-kit",
      createdBy: "user",
      creationSource: "web",
    });
    const chat = yield* agents.describeChat(threadId);
    assert.isNotNull(chat);
    return chat!;
  });

/** What a thread holds once its agent's process is running. */
const attachProcess = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make(`event:attached:${threadId}`),
      type: "provider-session.attached",
      threadId,
      driver,
      providerInstanceId: instanceId,
      occurredAt: now,
      payload: {
        id: ProviderSessionId.make(`session:${threadId}`),
        driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: "/work/sensor-kit",
        model: cheapModel.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    });
  });

const processesOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const records = yield* projections.getThreadRecords(threadId, ["providerSessions"]);
    return records.providerSessions.map((session) => session.id);
  });

const runsOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return (yield* orchestrator.getThreadProjection(threadId)).runs;
  });

it.effect("a device's agent starts in a thread under its chat, with the tier's model", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const chat = yield* openChat("starts");
    assert.deepEqual(chat, {
      threadId: ThreadId.make("thread:starts"),
      projectId,
      title: "Sensor kit",
      modelSelection: chatModel,
    });

    const turn = yield* agents.start({
      chat,
      title: "Probe pad · Fast",
      prompt: "Design devices/probe-pad.circuit.tsx.",
      modelSelection: cheapModel,
    });

    const projection = yield* orchestrator.getThreadProjection(turn.threadId);
    assert.deepEqual(projection.thread.lineage, {
      parentThreadId: chat.threadId,
      relationshipToParent: "subagent",
      rootThreadId: chat.threadId,
    });
    assert.isFalse(isListedThreadLineage(projection.thread.lineage));
    assert.strictEqual(projection.thread.title, "Probe pad · Fast");
    assert.deepEqual(projection.thread.modelSelection, cheapModel);
    // It works where its chat works and may do what its chat may, but it never only plans.
    assert.strictEqual(projection.thread.branch, "sensor-kit");
    assert.strictEqual(projection.thread.worktreePath, "/work/sensor-kit");
    assert.strictEqual(projection.thread.runtimeMode, "approval-required");
    assert.strictEqual(projection.thread.interactionMode, "default");
    assert.deepEqual(
      projection.runs.map((run) => run.id),
      [turn.runId],
    );
    assert.deepEqual(
      projection.messages.map((message) => [message.role, message.text]),
      [["user", "Design devices/probe-pad.circuit.tsx."]],
    );
    // The chat's own thread is untouched, and is still the only one a thread list shows.
    assert.deepEqual(yield* runsOf(chat.threadId), []);
    const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
    assert.deepEqual(
      listed.map((thread) => thread.id),
      [chat.threadId],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a follow-up is another turn in the device's own thread", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const chat = yield* openChat("follow-up");
    const first = yield* agents.start({
      chat,
      title: "Probe pad · Fast",
      prompt: "Design it.",
      modelSelection: cheapModel,
    });

    const second = yield* agents.followUp({
      chat,
      threadId: first.threadId,
      prompt: "It does not build: fix it.",
      modelSelection: cheapModel,
    });

    assert.strictEqual(second.threadId, first.threadId);
    assert.notStrictEqual(second.runId, first.runId);
    assert.deepEqual(
      (yield* runsOf(first.threadId)).map((run) => run.id),
      [first.runId, second.runId],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("stopping a device's agent ends its turn as stopped", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const chat = yield* openChat("stop");
    const turn = yield* agents.start({
      chat,
      title: "Probe pad · Fast",
      prompt: "Design it.",
      modelSelection: cheapModel,
    });

    yield* agents.stop({ chat, threadId: turn.threadId });

    assert.deepEqual(yield* agents.awaitTurn({ chat, turn, timeout: Duration.minutes(45) }), {
      status: "stopped",
      summary: null,
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a finished device's thread gives up its agent's process, and only its own", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const chat = yield* openChat("release");
    const turn = yield* agents.start({
      chat,
      title: "Probe pad · Fast",
      prompt: "Design it.",
      modelSelection: cheapModel,
    });
    yield* attachProcess(chat.threadId);
    yield* attachProcess(turn.threadId);

    // A turn in flight keeps its agent: it may be one somebody started in the thread themselves.
    yield* agents.release({ threadId: turn.threadId });
    assert.lengthOf(yield* processesOf(turn.threadId), 1);

    yield* agents.stop({ chat, threadId: turn.threadId });
    yield* agents.awaitTurn({ chat, turn, timeout: Duration.minutes(45) });
    yield* agents.release({ threadId: turn.threadId });
    // Nothing is left to give up the second time, which is not an error.
    yield* agents.release({ threadId: turn.threadId });

    assert.deepEqual(yield* processesOf(turn.threadId), []);
    assert.deepEqual(yield* processesOf(chat.threadId), [
      ProviderSessionId.make(`session:${chat.threadId}`),
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a turn that outlasts its time limit is stopped and reported as timed out", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const chat = yield* openChat("timeout");
    const turn = yield* agents.start({
      chat,
      title: "Probe pad · Fast",
      prompt: "Design it.",
      modelSelection: cheapModel,
    });

    const result = yield* agents.awaitTurn({ chat, turn, timeout: Duration.zero });

    assert.strictEqual(result.status, "timed-out");
    const run = (yield* runsOf(turn.threadId)).find((candidate) => candidate.id === turn.runId);
    assert.include(["interrupted", "cancelled"], run?.status);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("the chat hears how a dispatch went as a message that starts its next turn", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const chat = yield* openChat("notify");

    yield* agents.notifyChat({
      chat,
      text: "3 devices are done. 1 needs you: Probe pad.",
      summary: "3 of 4 devices done",
      outcome: "failed",
    });

    const projection = yield* orchestrator.getThreadProjection(chat.threadId);
    assert.deepEqual(
      projection.messages.map((message) => [message.text, message.notification]),
      [
        [
          "3 devices are done. 1 needs you: Probe pad.",
          {
            source: { kind: "background_task" },
            outcome: "failed",
            summary: "3 of 4 devices done",
          },
        ],
      ],
    );
    assert.lengthOf(projection.runs, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("there is no chat to work for once it is archived, or if it never was", () =>
  Effect.gen(function* () {
    const agents = yield* DeviceAgents.DeviceAgents;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const chat = yield* openChat("archived");
    assert.isNull(yield* agents.describeChat(ThreadId.make("thread:never-was")));

    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive:thread:archived"),
      threadId: chat.threadId,
    });

    assert.isNull(yield* agents.describeChat(chat.threadId));
  }).pipe(Effect.provide(layerTest)),
);
