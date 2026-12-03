import { assert, it } from "@effect/vitest";
import {
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2Command,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { CodexProviderCapabilitiesV2 } from "../../../src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../../../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../src/orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../../src/orchestration-v2/testkit/ProviderReplayHarness.ts";
import { withCreationProvenance } from "../../../src/orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../src/persistence/Sqlite.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process is needed to create threads"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "batch-child-thread" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const createThread = (
  threadId: ThreadId,
  childOfThreadId?: ThreadId,
): Extract<OrchestrationV2Command, { type: "thread.create" }> => ({
  type: "thread.create",
  commandId: CommandId.make(`create:${threadId}`),
  threadId,
  projectId: ProjectId.make("project:batch"),
  title: threadId,
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  createdBy: "agent",
  creationSource: "server",
  ...(childOfThreadId === undefined ? {} : { childOfThreadId }),
});

it.layer(layerTest)("a device agent's thread", (it) => {
  it.effect("is made under its chat, so thread lists show the chat and not its devices", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const chat = ThreadId.make("thread:chat");
      const device = ThreadId.make("thread:device");
      yield* orchestrator.dispatch(createThread(chat));

      yield* orchestrator.dispatch(createThread(device, chat));

      const shell = yield* projections.getThreadShell(device);
      assert.deepEqual(shell?.lineage, {
        parentThreadId: chat,
        relationshipToParent: "subagent",
        rootThreadId: chat,
      });
      assert.isFalse(shell === null || isListedThreadLineage(shell.lineage));
      // No delegated task stands behind it, so nothing waits on it or is woken by it.
      assert.isNull(shell?.forkedFrom);
      const parent = yield* projections.getThreadRecords(chat, ["subagents"]);
      assert.deepEqual(parent.subagents, []);
    }),
  );

  it.effect("cannot be made under a chat that does not exist", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;

      const exit = yield* Effect.exit(
        orchestrator.dispatch(
          createThread(ThreadId.make("thread:orphan"), ThreadId.make("thread:nobody")),
        ),
      );

      assert.strictEqual(exit._tag, "Failure");
    }),
  );
});

it("a client cannot make a thread under another: only the server names a parent", () => {
  const stamped = withCreationProvenance(
    createThread(ThreadId.make("thread:x"), ThreadId.make("thread:chat")),
    { createdBy: "user", creationSource: "web" },
  );
  assert.isFalse("childOfThreadId" in stamped);
});
