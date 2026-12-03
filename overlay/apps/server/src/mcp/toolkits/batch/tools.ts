/**
 * tscircuit batch: the tools a chat's agent runs a batch project's devices with. One chat works
 * on many devices, so these act on sets of them: list, plan, build, hand to tiered agents, hold
 * to rules, and lay out on panels. They are listed in batch projects only, and they carry what
 * an agent has to know about one, so other projects' chats pay nothing for them.
 */
import {
  BATCH_MAX_DEVICES,
  BatchCheckSource,
  BatchCommandResult,
  BatchDeviceId,
  BatchDeviceKind,
  BatchLongText,
  BatchName,
  BatchNewDevice,
  BatchPanelItem,
  BatchPanelMethod,
  BatchPanelMillimetres,
  BatchRuleScope,
  BatchSlug,
  BatchText,
  NonNegativeInt,
  OrchestratorMcpFailure,
  PositiveInt,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { AGENT_DEVICE_STATES } from "../../../tscircuit/batch/agentView.ts";
import * as Batch from "../../../tscircuit/batch/Batch.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    Batch.Batch,
  ],
};

const DeviceState = Schema.Literals(AGENT_DEVICE_STATES);
const DeviceIds = Schema.Array(BatchDeviceId).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(BATCH_MAX_DEVICES),
);

/** Which devices a tool acts on: the ones named, or every one in a state or with a tag. */
const Selection = {
  deviceIds: Schema.optional(DeviceIds),
  state: Schema.optional(DeviceState),
  tag: Schema.optional(Schema.String),
};

const DeviceLine = Schema.Struct({
  id: BatchDeviceId,
  name: Schema.String,
  kind: BatchDeviceKind,
  state: DeviceState,
  note: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
});

const DevicesTool = Tool.make("batch_devices", {
  ...shared,
  description:
    "List this project's devices: one line each with its state and what is wrong. Also the model tiers, rules and running agents. `state` or `tag` filters; `offset` pages. Read a device's files for more.",
  parameters: Schema.Struct({
    state: Selection.state,
    tag: Selection.tag,
    offset: Schema.optional(NonNegativeInt),
    limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(500))),
  }),
  success: Schema.Struct({
    total: NonNegativeInt,
    counts: Schema.Record(Schema.String, NonNegativeInt),
    devices: Schema.Array(DeviceLine),
    /** Matching devices after this page. */
    more: NonNegativeInt,
    tiers: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        model: Schema.String,
        maxAttempts: PositiveInt,
      }),
    ),
    rules: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        hasCheck: Schema.Boolean,
        failing: NonNegativeInt,
        checkFailure: Schema.optional(Schema.String),
      }),
    ),
    agents: Schema.Struct({
      working: NonNegativeInt,
      queued: NonNegativeInt,
      concurrency: PositiveInt,
    }),
    problem: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Title, "List devices")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBatchProjects);

const CreateDevicesTool = Tool.make("batch_create_devices", {
  ...shared,
  description:
    "Plan new devices. Each gets devices/<slug>/ with a placeholder board and its brief. Write each brief so an agent on a small model can build the device from it alone: parts, connectors, size, constraints. `batch_dispatch` then designs them.",
  parameters: Schema.Struct({
    devices: Schema.Array(BatchNewDevice).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  }),
  success: BatchCommandResult,
})
  .annotate(Tool.Title, "Plan devices")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.batchLeadOnly);

const BuildTool = Tool.make("batch_build", {
  ...shared,
  description:
    "Build devices with the project's tsci, a few at a time, and wait up to `waitSeconds` (default 120) for them. Returns each one's state and errors. No selection: everything out of date. A build also runs the rules' checks.",
  parameters: Schema.Struct({
    ...Selection,
    force: Schema.optional(Schema.Boolean),
    waitSeconds: Schema.optional(NonNegativeInt.check(Schema.isLessThanOrEqualTo(540))),
  }),
  success: Schema.Struct({
    queued: NonNegativeInt,
    /** Builds not finished when the wait ended. Call again to keep waiting. */
    unfinished: NonNegativeInt,
    devices: Schema.Array(DeviceLine),
    skipped: BatchCommandResult.fields.skipped,
  }),
})
  .annotate(Tool.Title, "Build devices")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideBatchProjects);

const DispatchTool = Tool.make("batch_dispatch", {
  ...shared,
  description:
    "This is a batch project: many devices, one board file each, and you run the batch. Do not design or fix devices one by one yourself. Give each to an agent of its own here, on the cheapest model tier; one that still fails its build or rules moves up a tier. No `instructions`: planned devices are designed, failing ones fixed. `instructions`: do that to each. `ruleId`: make each meet that rule. Returns at once. End your turn: one message wakes you when all have ended. Do not poll, and do not edit those devices meanwhile.",
  parameters: Schema.Struct({
    ...Selection,
    instructions: Schema.optional(BatchLongText),
    ruleId: Schema.optional(BatchSlug),
    tierId: Schema.optional(BatchSlug),
  }),
  success: BatchCommandResult,
})
  .annotate(Tool.Title, "Send devices to agents")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.batchLeadOnly);

const StopTool = Tool.make("batch_stop", {
  ...shared,
  description:
    "Stop device agents and builds. No selection: all of them. What an agent already changed stays.",
  parameters: Schema.Struct(Selection),
  success: Schema.Struct({ agentsStopped: NonNegativeInt, buildsStopped: NonNegativeInt }),
})
  .annotate(Tool.Title, "Stop device work")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.batchLeadOnly);

const SaveRuleTool = Tool.make("batch_save_rule", {
  ...shared,
  description:
    "Save a rule every device in scope must meet, as rules/<id>/. A requirement many devices share is a rule, not an edit you repeat. `requirement`: what must hold, in words an agent can act on. `check`: source of check.ts, `export default (circuitJson, device) => string[]` returning problems (none = pass); it runs after every build. `waive` exempts one device with a reason (null reason removes it). Device agents are held to rules.",
  parameters: Schema.Struct({
    id: BatchSlug,
    title: Schema.optional(BatchName),
    requirement: Schema.optional(BatchLongText),
    scope: Schema.optional(BatchRuleScope),
    check: Schema.optional(Schema.NullOr(BatchCheckSource)),
    waive: Schema.optional(
      Schema.Struct({ deviceId: BatchDeviceId, reason: Schema.NullOr(BatchText) }),
    ),
    delete: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    id: Schema.String,
    deleted: Schema.Boolean,
    /** Devices the rule's check fails on now. */
    failing: Schema.Array(DeviceLine),
    checkFailure: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Title, "Save a rule")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.batchLeadOnly);

const PanelizeTool = Tool.make("batch_panelize", {
  ...shared,
  description:
    "Lay built devices out on manufacturing panels and build them: `count` copies of each, at most `maxWidthMm` by `maxHeightMm` (default 100 by 100), as many panels as that takes. Writes panels/<slug>.circuit.tsx, then <slug>-2 and so on. Saving a slug again replaces its panels.",
  parameters: Schema.Struct({
    slug: BatchSlug,
    title: Schema.optional(BatchName),
    items: Schema.Array(BatchPanelItem).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    maxWidthMm: Schema.optional(BatchPanelMillimetres),
    maxHeightMm: Schema.optional(BatchPanelMillimetres),
    gapMm: Schema.optional(BatchPanelMillimetres),
    edgeMm: Schema.optional(BatchPanelMillimetres),
    method: Schema.optional(BatchPanelMethod),
  }),
  success: BatchCommandResult,
})
  .annotate(Tool.Title, "Lay out panels")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.batchLeadOnly);

export const BatchToolkit = Toolkit.make(
  DevicesTool,
  CreateDevicesTool,
  BuildTool,
  DispatchTool,
  StopTool,
  SaveRuleTool,
  PanelizeTool,
);
