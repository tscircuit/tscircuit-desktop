/**
 * tscircuit batch: tells whether the thread an agent calls from belongs to a batch project, so
 * the batch tools are listed there and nowhere else.
 */
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as Batch from "./Batch.ts";

export class BatchCallers extends Context.Service<
  BatchCallers,
  {
    /** False for a thread that is gone, or whose folder cannot be told. */
    readonly isBatchThread: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("t3/tscircuit/batch/BatchCallers") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const batch = yield* Batch.Batch;

  const isBatchThread: BatchCallers["Service"]["isBatchThread"] = Effect.fn(
    "BatchCallers.isBatchThread",
  )(
    function* (threadId) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell === null) return false;
      // A thread in a worktree works on that copy of the project, batch file included.
      if (shell.worktreePath !== null) return yield* batch.isBatchProject(shell.worktreePath);
      const project = yield* projects.getById(shell.projectId);
      return Option.isSome(project)
        ? yield* batch.isBatchProject(project.value.workspaceRoot)
        : false;
    },
    Effect.orElseSucceed(() => false),
  );

  return BatchCallers.of({ isBatchThread });
});

export const layer = Layer.effect(BatchCallers, make);
