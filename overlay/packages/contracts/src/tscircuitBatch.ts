/**
 * tscircuit batch: one chat works on many devices. A device is one board file in the project
 * (`*.circuit.tsx`), built on its own by `tsci build`. These are the shapes the Devices tab and
 * the agent's tools exchange with the server that owns the project folder.
 */
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, ThreadId } from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const BATCH_PATH_MAX_LENGTH = 512;
const BATCH_NAME_MAX_LENGTH = 120;
const BATCH_TEXT_MAX_LENGTH = 400;
const BATCH_CHECK_MAX_LENGTH = 40_000;
const BATCH_BRIEF_MAX_LENGTH = 8_000;
export const BATCH_MAX_DEVICES = 2_000;
const BATCH_MAX_TAGS = 16;
const BATCH_MAX_TIERS = 6;
export const BATCH_MAX_PROBLEMS = 3;
export const BATCH_MAX_RULES = 100;
export const BATCH_MAX_PANEL_BOARDS = 500;

const BatchPath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(BATCH_PATH_MAX_LENGTH),
);
export const BatchName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(BATCH_NAME_MAX_LENGTH),
);
export const BatchText = Schema.String.check(Schema.isMaxLength(BATCH_TEXT_MAX_LENGTH));
/** A brief, a rule's requirement, or what to do to each device. */
export const BatchLongText = Schema.String.check(Schema.isMaxLength(BATCH_BRIEF_MAX_LENGTH));
export const BatchCheckSource = Schema.String.check(Schema.isMaxLength(BATCH_CHECK_MAX_LENGTH));
export const BatchSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/, {
    description: "Lower-case letters, digits and hyphens, starting with a letter or digit.",
  }),
);
const BatchTag = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));
const BatchTags = Schema.Array(BatchTag).check(Schema.isMaxLength(BATCH_MAX_TAGS));

/** A device is named by its board file, relative to the project folder. */
export const BatchDeviceId = BatchPath;
export type BatchDeviceId = typeof BatchDeviceId.Type;

export const BatchDeviceKind = Schema.Literals(["device", "panel"]);
export type BatchDeviceKind = typeof BatchDeviceKind.Type;

export const BatchBuildStatus = Schema.Literals([
  "none",
  "queued",
  "building",
  "passed",
  "failed",
  "cancelled",
]);
export type BatchBuildStatus = typeof BatchBuildStatus.Type;

export const BatchBuildProblem = Schema.Struct({
  /** The circuit JSON error type, such as `pcb_trace_missing_error`. */
  kind: BatchName,
  message: BatchText,
});
export type BatchBuildProblem = typeof BatchBuildProblem.Type;

export const BatchDeviceBuild = Schema.Struct({
  status: BatchBuildStatus,
  /** The board's sources changed after its last build started. */
  stale: Schema.Boolean,
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  durationMs: Schema.NullOr(NonNegativeInt),
  errorCount: NonNegativeInt,
  warningCount: NonNegativeInt,
  /** The first few errors, for a card. The full list is the build's errors.json. */
  problems: Schema.Array(BatchBuildProblem),
  /** Why the build could not run or finish at all, as opposed to a board with errors in it. */
  failure: Schema.NullOr(BatchText),
  /** The folder `tsci build` wrote to, relative to the project folder. */
  outputDirectory: Schema.NullOr(BatchPath),
  /** A render of the board, relative to the project folder. */
  image: Schema.NullOr(BatchPath),
  /** Changes whenever the render does, so a client can tell a new image from a cached one. */
  imageRevision: Schema.NullOr(Schema.String),
  board: Schema.NullOr(
    Schema.Struct({
      widthMm: Schema.Finite,
      heightMm: Schema.Finite,
      layers: PositiveInt,
    }),
  ),
  componentCount: Schema.NullOr(NonNegativeInt),
});
export type BatchDeviceBuild = typeof BatchDeviceBuild.Type;

export const BatchAgentStatus = Schema.Literals([
  "queued",
  "working",
  /** The agent's turn ended and the device is being built to see whether it worked. */
  "checking",
  "done",
  "failed",
  "stopped",
]);
export type BatchAgentStatus = typeof BatchAgentStatus.Type;

/** One agent turn on a device, and how the build and checks after it went. */
export const BatchAgentStep = Schema.Struct({
  tierId: Schema.NullOr(BatchSlug),
  tierLabel: BatchName,
  /** The thread the turn ran in. A device that moves up a tier gets a new one. */
  threadId: Schema.NullOr(ThreadId),
  startedAt: IsoDateTime,
  /** When the turn and the check after it were over. Null while either is going. */
  finishedAt: Schema.NullOr(IsoDateTime),
  outcome: Schema.Literals(["working", "checking", "passed", "failed", "stopped"]),
  /** What was still wrong after it, in a line. */
  problem: Schema.NullOr(BatchText),
});
export type BatchAgentStep = typeof BatchAgentStep.Type;

/** The agent work last asked for on a device, and how far it got. */
export const BatchDeviceAgent = Schema.Struct({
  status: BatchAgentStatus,
  /** The run it belongs to: the devices handed to agents since agents last had nothing to do. */
  runId: Schema.String,
  /** Every turn so far, oldest first. */
  steps: Schema.Array(BatchAgentStep),
  /** The tier it is at, by id. Null when the project has no tiers and the chat's model is used. */
  tierId: Schema.NullOr(BatchSlug),
  tierLabel: BatchName,
  model: BatchName,
  /** Agent turns started for this work so far, across tiers. */
  attempts: NonNegativeInt,
  /** What was asked for, in a few words: design it, fix its build, apply a rule. */
  purpose: BatchName,
  /** The device's own thread, where its agent works. */
  threadId: Schema.NullOr(ThreadId),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  /** Why it ended as it did, or what the agent said last. */
  summary: Schema.NullOr(BatchText),
  /** What its agent is doing right now, in a line. Null unless a turn of it is going on. */
  activity: Schema.NullOr(BatchText),
});
export type BatchDeviceAgent = typeof BatchDeviceAgent.Type;

export const BatchRuleOutcome = Schema.Literals(["pass", "fail", "waived"]);
export type BatchRuleOutcome = typeof BatchRuleOutcome.Type;

export const BatchDeviceRuleResult = Schema.Struct({
  ruleId: BatchSlug,
  outcome: BatchRuleOutcome,
  /** What the check found, or why the rule is waived for this device. */
  detail: Schema.NullOr(BatchText),
});
export type BatchDeviceRuleResult = typeof BatchDeviceRuleResult.Type;

export const BatchPanelItem = Schema.Struct({
  deviceId: BatchDeviceId,
  count: PositiveInt.check(Schema.isLessThanOrEqualTo(BATCH_MAX_PANEL_BOARDS)),
});
export type BatchPanelItem = typeof BatchPanelItem.Type;

/** What a panel made here holds. Panels written by hand have none of this. */
export const BatchPanelContents = Schema.Struct({
  items: Schema.Array(BatchPanelItem),
  boardCount: NonNegativeInt,
  widthMm: Schema.Finite,
  heightMm: Schema.Finite,
});
export type BatchPanelContents = typeof BatchPanelContents.Type;

export const BatchDevice = Schema.Struct({
  id: BatchDeviceId,
  name: BatchName,
  kind: BatchDeviceKind,
  description: Schema.NullOr(BatchText),
  tags: BatchTags,
  /** How many of this device to make, when the project says. Panels count boards with it. */
  quantity: Schema.NullOr(PositiveInt),
  /** True when the device has a written brief for an agent to build against. */
  hasBrief: Schema.Boolean,
  /** True for a device with nothing designed yet: its board file is still a placeholder. */
  planned: Schema.Boolean,
  build: BatchDeviceBuild,
  agent: Schema.NullOr(BatchDeviceAgent),
  /** Results of the rules that apply to this device and have been checked against its last build. */
  rules: Schema.Array(BatchDeviceRuleResult),
  panel: Schema.NullOr(BatchPanelContents),
});
export type BatchDevice = typeof BatchDevice.Type;

export const BatchDeviceStanding = Schema.Literals([
  "working",
  "building",
  "queued",
  "failed",
  "stale",
  "planned",
  "unbuilt",
  "passed",
]);
export type BatchDeviceStanding = typeof BatchDeviceStanding.Type;

/**
 * Where a device stands, in the one word a list shows for it. Work under way comes first, and a
 * build its sources have moved past says nothing about the device as it is now.
 */
export function batchDeviceStanding(
  device: Pick<BatchDevice, "planned" | "build" | "agent" | "rules">,
): BatchDeviceStanding {
  const agent = device.agent?.status;
  if (agent === "queued" || agent === "working" || agent === "checking") return "working";
  if (device.build.status === "building") return "building";
  if (device.build.status === "queued") return "queued";
  if (device.planned) return "planned";
  if (device.build.status === "none" || device.build.status === "cancelled") return "unbuilt";
  if (device.build.stale) return "stale";
  return device.build.status === "failed" || device.rules.some((rule) => rule.outcome === "fail")
    ? "failed"
    : "passed";
}

/** One rung of the model ladder: the cheapest tier first. */
export const BatchTier = Schema.Struct({
  id: BatchSlug,
  label: BatchName,
  instanceId: ProviderInstanceId,
  model: BatchName,
  options: Schema.optional(ProviderOptionSelections),
  /** Agents a device gets at this tier before the next one up takes over. */
  maxAttempts: PositiveInt.check(Schema.isLessThanOrEqualTo(10)),
});
export type BatchTier = typeof BatchTier.Type;

export const BatchRuleScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("tags"), tags: BatchTags }),
  Schema.Struct({
    kind: Schema.Literal("devices"),
    deviceIds: Schema.Array(BatchDeviceId).check(Schema.isMaxLength(BATCH_MAX_DEVICES)),
  }),
]);
export type BatchRuleScope = typeof BatchRuleScope.Type;

export const BatchRule = Schema.Struct({
  id: BatchSlug,
  title: BatchName,
  /** What every device in scope must satisfy, in words an agent can act on. */
  requirement: BatchLongText,
  scope: BatchRuleScope,
  /** True when the rule has a script that checks a built board's circuit JSON. */
  hasCheck: Schema.Boolean,
  /** Why the rule's check could not run at all, when it could not. */
  checkFailure: Schema.NullOr(BatchText),
  /** Devices the rule deliberately does not hold for, with the reason. */
  waivers: Schema.Array(Schema.Struct({ deviceId: BatchDeviceId, reason: BatchText })),
});
export type BatchRule = typeof BatchRule.Type;

export const BatchToolchain = Schema.Struct({
  /** Whether a `tsci` command was found for this project. */
  status: Schema.Literals(["ready", "missing"]),
  /** Where it was found: the project's own install, or the machine's. */
  source: Schema.NullOr(Schema.Literals(["project", "path"])),
});
export type BatchToolchain = typeof BatchToolchain.Type;

export const BatchSnapshot = Schema.Struct({
  /** Changes whenever anything else in the snapshot does. */
  revision: Schema.String,
  /** False for a project that is not a batch project: nothing else here is filled in then. */
  enabled: Schema.Boolean,
  devices: Schema.Array(BatchDevice),
  /** True when the project has more board files than are listed. */
  truncated: Schema.Boolean,
  builds: Schema.Struct({
    running: NonNegativeInt,
    queued: NonNegativeInt,
    concurrency: PositiveInt,
  }),
  agents: Schema.Struct({
    working: NonNegativeInt,
    queued: NonNegativeInt,
    concurrency: PositiveInt,
    /** The latest run, while the server remembers it. Its devices carry its id. */
    run: Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        startedAt: IsoDateTime,
        finishedAt: Schema.NullOr(IsoDateTime),
      }),
    ),
  }),
  toolchain: BatchToolchain,
  tiers: Schema.Array(BatchTier),
  rules: Schema.Array(BatchRule),
});
export type BatchSnapshot = typeof BatchSnapshot.Type;

export const BatchSnapshotInput = Schema.Struct({
  cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  /** The revision the client already holds. The answer says `unchanged` when it still stands. */
  knownRevision: Schema.optional(Schema.String),
  /** Look at the project's files again first, as after an agent's edit. */
  rescan: Schema.optional(Schema.Boolean),
});
export type BatchSnapshotInput = typeof BatchSnapshotInput.Type;

export const BatchSnapshotResult = Schema.Union([
  Schema.Struct({ unchanged: Schema.Literal(true), revision: Schema.String }),
  Schema.Struct({ unchanged: Schema.Literal(false), snapshot: BatchSnapshot }),
]);
export type BatchSnapshotResult = typeof BatchSnapshotResult.Type;

const BatchDeviceSelection = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("devices"),
    deviceIds: Schema.Array(BatchDeviceId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BATCH_MAX_DEVICES),
    ),
  }),
  /** Every device whose sources changed since its last build, or that was never built. */
  Schema.Struct({ kind: Schema.Literal("stale") }),
  Schema.Struct({ kind: Schema.Literal("all") }),
]);
export type BatchDeviceSelection = typeof BatchDeviceSelection.Type;

export const BatchPanelMillimetres = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(2_000),
);
export const BatchPanelMethod = Schema.Literals(["tab-routing", "outline_routing", "none"]);
export type BatchPanelMethod = typeof BatchPanelMethod.Type;

export const BatchNewDevice = Schema.Struct({
  slug: BatchSlug,
  title: Schema.optional(BatchName),
  description: Schema.optional(BatchText),
  tags: Schema.optional(BatchTags),
  quantity: Schema.optional(PositiveInt),
  /** What the device must be, for the agent that builds it. */
  brief: Schema.optional(BatchLongText),
});
export type BatchNewDevice = typeof BatchNewDevice.Type;

export const BatchCommand = Schema.Union([
  /**
   * Makes the project a batch project, or an ordinary one again. Its devices, rules and panels
   * are files either way; only the tiers and limits kept for the batch are given up.
   */
  Schema.Struct({ kind: Schema.Literal("setEnabled"), enabled: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("build"),
    devices: BatchDeviceSelection,
    /** Build even when the last build is current. */
    force: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("cancelBuilds"), devices: BatchDeviceSelection }),
  Schema.Struct({
    kind: Schema.Literal("createDevices"),
    devices: Schema.Array(BatchNewDevice).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  }),
  Schema.Struct({
    kind: Schema.Literal("updateDevice"),
    deviceId: BatchDeviceId,
    title: Schema.optional(BatchName),
    description: Schema.optional(BatchText),
    tags: Schema.optional(BatchTags),
    quantity: Schema.optional(Schema.NullOr(PositiveInt)),
  }),
  Schema.Struct({
    kind: Schema.Literal("setTiers"),
    tiers: Schema.Array(BatchTier).check(Schema.isMaxLength(BATCH_MAX_TIERS)),
  }),
  Schema.Struct({
    kind: Schema.Literal("saveRule"),
    id: BatchSlug,
    title: BatchName,
    requirement: BatchLongText,
    scope: BatchRuleScope,
    /** The check script's source. Null removes the check. Absent leaves it as it is. */
    check: Schema.optional(Schema.NullOr(BatchCheckSource)),
  }),
  Schema.Struct({ kind: Schema.Literal("deleteRule"), id: BatchSlug }),
  Schema.Struct({
    kind: Schema.Literal("waiveRule"),
    id: BatchSlug,
    deviceId: BatchDeviceId,
    /** Null takes the waiver away. */
    reason: Schema.NullOr(BatchText),
  }),
  Schema.Struct({
    kind: Schema.Literal("checkRules"),
    devices: BatchDeviceSelection,
    /** Only these rules. Every rule when absent. */
    ruleIds: Schema.optional(Schema.Array(BatchSlug).check(Schema.isMaxLength(BATCH_MAX_RULES))),
  }),
  /** Gives each device to an agent of its own, cheapest tier first. */
  Schema.Struct({
    kind: Schema.Literal("dispatch"),
    devices: BatchDeviceSelection,
    /** The chat the work is for. The devices' agents run as its children and report to it. */
    threadId: ThreadId,
    /** What to do to each device. Without it a device is designed from its brief, or fixed. */
    instructions: Schema.optional(BatchLongText),
    /** Make each device satisfy this rule. */
    ruleId: Schema.optional(BatchSlug),
    /** The tier to start at. The cheapest when absent. */
    tierId: Schema.optional(BatchSlug),
    /** Tell the chat's agent, once, when every one of these devices has ended. */
    report: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("stopAgents"), devices: BatchDeviceSelection }),
  /** Lays the devices out on as many panels as their sizes need and writes each as a board file. */
  Schema.Struct({
    kind: Schema.Literal("savePanel"),
    slug: BatchSlug,
    title: Schema.optional(BatchName),
    items: Schema.Array(BatchPanelItem).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    maxWidthMm: Schema.optional(BatchPanelMillimetres),
    maxHeightMm: Schema.optional(BatchPanelMillimetres),
    /** Space between boards, for the router that cuts them apart. */
    gapMm: Schema.optional(BatchPanelMillimetres),
    /** The frame left around the boards. */
    edgeMm: Schema.optional(BatchPanelMillimetres),
    method: Schema.optional(BatchPanelMethod),
  }),
]);
export type BatchCommand = typeof BatchCommand.Type;

export const BatchCommandInput = Schema.Struct({
  cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  command: BatchCommand,
});
export type BatchCommandInput = typeof BatchCommandInput.Type;

export const BatchCommandResult = Schema.Struct({
  /** How many devices the command applied to. */
  affected: NonNegativeInt,
  /** What the command left out, and why, for a person to read. */
  skipped: Schema.Array(Schema.Struct({ deviceId: BatchDeviceId, reason: BatchText })),
  /** Board files the command wrote, such as the panels it laid out. */
  created: Schema.optional(Schema.Array(BatchDeviceId)),
});
export type BatchCommandResult = typeof BatchCommandResult.Type;

export class BatchError extends Schema.TaggedError<BatchError>()("BatchError", {
  reason: Schema.Literals([
    "workspace_unavailable",
    "not_batch_project",
    "invalid_request",
    "not_found",
    "conflict",
    "io_failed",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
