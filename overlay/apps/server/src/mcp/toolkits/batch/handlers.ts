import {
  type BatchCommand,
  type BatchDeviceSelection,
  type BatchError,
  type BatchSnapshot,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Project from "../../../project/ProjectService.ts";
import { devicesFor, devicesView, linesFor } from "../../../tscircuit/batch/agentView.ts";
import * as Batch from "../../../tscircuit/batch/Batch.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { BatchToolkit } from "./tools.ts";

const DEFAULT_PAGE = 200;
const DEFAULT_BUILD_WAIT_SECONDS = 120;

const failure = (error: BatchError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "io_failed" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

/** The calling thread and the folder its project's devices are in. */
const callerProject = Effect.gen(function* () {
  const {
    projection: { thread },
  } = yield* readThread();
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread's project was not found.",
    });
  }
  return {
    thread,
    cwd: thread.worktreePath ?? project.value.workspaceRoot,
    batch: yield* Batch.Batch,
  };
});

const current = (batch: Batch.Batch["Service"], cwd: string) =>
  batch.snapshot({ cwd, rescan: true }).pipe(
    Effect.mapError(failure),
    Effect.flatMap((result) =>
      result.unchanged
        ? Effect.die("A snapshot asked for in full came back unchanged.")
        : Effect.succeed(result.snapshot),
    ),
  );

const run = (batch: Batch.Batch["Service"], cwd: string, command: BatchCommand) =>
  batch.command({ cwd, command }).pipe(Effect.mapError(failure));

type Picked = Parameters<typeof devicesFor>[1];

/** Null when the tool call picked nothing, which a tool reads as "everything it applies to". */
const pick = (snapshot: BatchSnapshot, input: Picked): BatchDeviceSelection | null => {
  if (input.deviceIds === undefined && input.state === undefined && input.tag === undefined) {
    return null;
  }
  const deviceIds = devicesFor(snapshot, input);
  return deviceIds.length === 0 ? null : { kind: "devices", deviceIds };
};

const nothingPicked = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "No device matches. batch_devices lists them.",
  });

const handlers = {
  batch_devices: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      return devicesView(yield* current(batch, cwd), {
        state: input.state,
        tag: input.tag,
        offset: input.offset ?? 0,
        limit: input.limit ?? DEFAULT_PAGE,
      });
    }),
  ),
  batch_create_devices: McpToolAccess.actsAsCaller(({ devices }) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      return yield* run(batch, cwd, { kind: "createDevices", devices });
    }),
  ),
  batch_build: McpToolAccess.actsAsCaller(({ force, waitSeconds, ...picked }) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      const selection = pick(yield* current(batch, cwd), picked);
      const picksNothing =
        picked.deviceIds === undefined && picked.state === undefined && picked.tag === undefined;
      if (selection === null && !picksNothing) return yield* nothingPicked();
      const devices = selection ?? { kind: "stale" as const };
      const built = yield* batch
        .buildAndWait({
          cwd,
          devices,
          force,
          timeout: Duration.seconds(waitSeconds ?? DEFAULT_BUILD_WAIT_SECONDS),
        })
        .pipe(Effect.mapError(failure));
      const skippedIds = new Set(built.result.skipped.map((skipped) => skipped.deviceId));
      const named =
        devices.kind === "devices"
          ? devices.deviceIds
          : // Without a selection the answer is what was out of date, which is what it built.
            built.snapshot.devices
              .filter((device) => !skippedIds.has(device.id))
              .map((device) => device.id);
      return {
        queued: built.result.affected,
        unfinished: built.unfinished,
        devices:
          devices.kind === "devices" || built.result.affected > 0
            ? linesFor(built.snapshot, named).slice(0, DEFAULT_PAGE)
            : [],
        skipped: built.result.skipped.filter((skipped) => skipped.reason !== "Up to date."),
      };
    }),
  ),
  batch_dispatch: McpToolAccess.actsAsCaller(({ instructions, ruleId, tierId, ...picked }) =>
    Effect.gen(function* () {
      const { batch, cwd, thread } = yield* callerProject;
      if (thread.lineage.relationshipToParent === "subagent") {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "A device's agent does not start other agents. Finish your own device.",
        });
      }
      const selection = pick(yield* current(batch, cwd), picked);
      if (selection === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Say which devices: `deviceIds`, or a `state` such as planned or failing, or a `tag`.",
        });
      }
      return yield* run(batch, cwd, {
        kind: "dispatch",
        devices: selection,
        threadId: thread.id,
        report: true,
        ...(instructions === undefined ? {} : { instructions }),
        ...(ruleId === undefined ? {} : { ruleId }),
        ...(tierId === undefined ? {} : { tierId }),
      });
    }),
  ),
  batch_stop: McpToolAccess.actsAsCaller((picked) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      const devices = pick(yield* current(batch, cwd), picked) ?? { kind: "all" as const };
      const agents = yield* run(batch, cwd, { kind: "stopAgents", devices });
      const builds = yield* run(batch, cwd, { kind: "cancelBuilds", devices });
      return { agentsStopped: agents.affected, buildsStopped: builds.affected };
    }),
  ),
  batch_save_rule: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      if (input.delete === true) {
        yield* run(batch, cwd, { kind: "deleteRule", id: input.id });
        return { id: input.id, deleted: true, failing: [] };
      }
      const existing = (yield* current(batch, cwd)).rules.find((rule) => rule.id === input.id);
      const changesRule =
        input.title !== undefined ||
        input.requirement !== undefined ||
        input.scope !== undefined ||
        input.check !== undefined;
      if (existing === undefined && input.requirement === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `There is no rule ${input.id} yet. A new rule needs \`requirement\`.`,
        });
      }
      if (changesRule || existing === undefined) {
        yield* run(batch, cwd, {
          kind: "saveRule",
          id: input.id,
          title: input.title ?? existing?.title ?? input.id,
          requirement: input.requirement ?? existing?.requirement ?? "",
          scope: input.scope ?? existing?.scope ?? { kind: "all" },
          ...(input.check === undefined ? {} : { check: input.check }),
        });
      }
      if (input.waive !== undefined) {
        yield* run(batch, cwd, { kind: "waiveRule", id: input.id, ...input.waive });
      }
      const after = yield* current(batch, cwd);
      const rule = after.rules.find((candidate) => candidate.id === input.id);
      const failing = after.devices
        .filter((device) =>
          device.rules.some((result) => result.ruleId === input.id && result.outcome === "fail"),
        )
        .map((device) => device.id);
      return {
        id: input.id,
        deleted: false,
        failing: linesFor(after, failing).slice(0, DEFAULT_PAGE),
        ...(rule?.checkFailure == null ? {} : { checkFailure: rule.checkFailure }),
      };
    }),
  ),
  batch_panelize: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { batch, cwd } = yield* callerProject;
      return yield* run(batch, cwd, { kind: "savePanel", ...input });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BatchToolkit.tools>;

export const layer = McpToolAccess.toLayer(BatchToolkit, handlers);
