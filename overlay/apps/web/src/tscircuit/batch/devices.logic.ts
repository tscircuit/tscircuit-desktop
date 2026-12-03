/**
 * tscircuit batch: how the Devices tab reads a project's devices. One word per device for where
 * it stands, the groups a person filters by, and the order they are listed in.
 */
import {
  type BatchDevice,
  type BatchDeviceAgent,
  batchDeviceStanding,
  type BatchDeviceStanding,
  type BatchRule,
} from "@t3tools/contracts";

/** Where a device stands, most pressing first. A card shows exactly one. */
export type DeviceStanding = BatchDeviceStanding;
export const deviceStanding = batchDeviceStanding;

export const STANDING_LABEL: Record<DeviceStanding, string> = {
  working: "Agent working",
  building: "Building",
  queued: "Queued",
  failed: "Failing",
  stale: "Out of date",
  planned: "Planned",
  unbuilt: "Not built",
  passed: "Passing",
};

/** The groups the filter row offers. A device is in exactly one besides "all". */
export type DeviceFilter = "all" | "attention" | "progress" | "planned" | "passed";

export const DEVICE_FILTERS: ReadonlyArray<{ readonly id: DeviceFilter; readonly label: string }> =
  [
    { id: "all", label: "All" },
    { id: "attention", label: "Needs attention" },
    { id: "progress", label: "In progress" },
    { id: "planned", label: "Planned" },
    { id: "passed", label: "Passing" },
  ];

const FILTER_OF: Record<DeviceStanding, Exclude<DeviceFilter, "all">> = {
  working: "progress",
  building: "progress",
  queued: "progress",
  failed: "attention",
  stale: "attention",
  unbuilt: "attention",
  planned: "planned",
  passed: "passed",
};

/** True when a device's agents ran out of tiers and attempts and it still does not pass. */
export const agentsGaveUp = (device: BatchDevice): boolean =>
  device.agent?.status === "failed" && deviceStanding(device) !== "passed";

/** A planned device its agents gave up on is not waiting its turn any more: somebody has to look. */
const gaveUpOnPlan = (device: BatchDevice) =>
  deviceStanding(device) === "planned" && agentsGaveUp(device);

const deviceFilterOf = (device: BatchDevice): Exclude<DeviceFilter, "all"> =>
  gaveUpOnPlan(device) ? "attention" : FILTER_OF[deviceStanding(device)];

export function countByFilter(devices: ReadonlyArray<BatchDevice>): Record<DeviceFilter, number> {
  const counts: Record<DeviceFilter, number> = {
    all: devices.length,
    attention: 0,
    progress: 0,
    planned: 0,
    passed: 0,
  };
  for (const device of devices) counts[deviceFilterOf(device)] += 1;
  return counts;
}

export type DeviceSort = "name" | "standing" | "size" | "recent";

export const DEVICE_SORTS: ReadonlyArray<{ readonly id: DeviceSort; readonly label: string }> = [
  { id: "name", label: "Name" },
  { id: "standing", label: "Status" },
  { id: "size", label: "Board size" },
  { id: "recent", label: "Last built" },
];

const STANDING_ORDER: ReadonlyArray<DeviceStanding> = [
  "failed",
  "stale",
  "unbuilt",
  "working",
  "building",
  "queued",
  "planned",
  "passed",
];

const standingRank = (device: BatchDevice) =>
  STANDING_ORDER.indexOf(gaveUpOnPlan(device) ? "unbuilt" : deviceStanding(device));

const boardArea = (device: BatchDevice) =>
  device.build.board === null ? -1 : device.build.board.widthMm * device.build.board.heightMm;

const byName = (a: BatchDevice, b: BatchDevice) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) ||
  a.id.localeCompare(b.id);

function sortDevices(
  devices: ReadonlyArray<BatchDevice>,
  sort: DeviceSort,
): ReadonlyArray<BatchDevice> {
  switch (sort) {
    case "name":
      return devices.toSorted(byName);
    case "standing":
      return devices.toSorted((a, b) => standingRank(a) - standingRank(b) || byName(a, b));
    case "size":
      return devices.toSorted((a, b) => boardArea(b) - boardArea(a) || byName(a, b));
    case "recent":
      return devices.toSorted(
        (a, b) =>
          (b.build.finishedAt ?? "").localeCompare(a.build.finishedAt ?? "") || byName(a, b),
      );
  }
}

export interface DeviceQuery {
  readonly filter: DeviceFilter;
  /** Free text matched against a device's name, path, tags and description. */
  readonly search: string;
  /** Only devices carrying every one of these tags. */
  readonly tags: ReadonlyArray<string>;
  readonly sort: DeviceSort;
  /** Only devices that fail this rule. */
  readonly failingRule: string | null;
}

export function queryDevices(
  devices: ReadonlyArray<BatchDevice>,
  query: DeviceQuery,
): ReadonlyArray<BatchDevice> {
  const words = query.search.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = devices.filter((device) => {
    if (query.filter !== "all" && deviceFilterOf(device) !== query.filter) return false;
    if (!query.tags.every((tag) => device.tags.includes(tag))) return false;
    if (
      query.failingRule !== null &&
      !device.rules.some((rule) => rule.ruleId === query.failingRule && rule.outcome === "fail")
    ) {
      return false;
    }
    if (words.length === 0) return true;
    const text = [device.name, device.id, device.description ?? "", ...device.tags]
      .join("\n")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return sortDevices(matching, query.sort);
}

/** Every tag in use, the most common first. */
export function tagsInUse(
  devices: ReadonlyArray<BatchDevice>,
): ReadonlyArray<{ readonly tag: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const device of devices) {
    for (const tag of device.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .toSorted((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * The selection after a click on one device. A plain click toggles it; a shift-click selects
 * everything between it and the last device clicked, in the order shown.
 */
export function selectionAfterClick(input: {
  readonly selected: ReadonlySet<string>;
  readonly shown: ReadonlyArray<string>;
  readonly clicked: string;
  readonly anchor: string | null;
  readonly range: boolean;
}): ReadonlySet<string> {
  const next = new Set(input.selected);
  const from = input.anchor === null ? -1 : input.shown.indexOf(input.anchor);
  const to = input.shown.indexOf(input.clicked);
  if (input.range && from !== -1 && to !== -1) {
    for (const id of input.shown.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
    return next;
  }
  if (next.has(input.clicked)) next.delete(input.clicked);
  else next.add(input.clicked);
  return next;
}

/** A selection only ever names devices that still exist. */
export function pruneSelection(
  selected: ReadonlySet<string>,
  devices: ReadonlyArray<BatchDevice>,
): ReadonlySet<string> {
  const present = new Set(devices.map((device) => device.id));
  const kept = [...selected].filter((id) => present.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}

export const formatBoardSize = (board: NonNullable<BatchDevice["build"]["board"]>): string => {
  const side = (millimetres: number) => String(Math.round(millimetres * 10) / 10);
  return `${side(board.widthMm)} × ${side(board.heightMm)} mm`;
};

/** A short line for what is wrong with a device's last build. Null when nothing is. */
export function buildProblemSummary(device: BatchDevice): string | null {
  const { build } = device;
  if (build.failure !== null) return build.failure;
  if (build.errorCount === 0) return null;
  const first = build.problems[0]?.message;
  if (first === undefined) return `${build.errorCount} errors`;
  return build.errorCount === 1 ? first : `${first} (+${build.errorCount - 1} more)`;
}

/** What is wrong with a device as it stands: its build first, then the first rule it fails. */
export function deviceProblem(
  device: BatchDevice,
  rules: ReadonlyArray<Pick<BatchRule, "id" | "title">>,
): string | null {
  if (deviceStanding(device) !== "failed") return null;
  const build = buildProblemSummary(device);
  if (build !== null) return build;
  const failed = device.rules.filter((rule) => rule.outcome === "fail");
  const first = failed[0];
  if (first === undefined) return null;
  const title = rules.find((rule) => rule.id === first.ruleId)?.title ?? first.ruleId;
  const text = first.detail ? `${title}: ${first.detail}` : `Does not meet "${title}"`;
  return failed.length === 1 ? text : `${text} (+${failed.length - 1} more rules)`;
}

/** What a device's agent is doing or how it ended, in a few words. Null when there is none. */
export function agentSummary(device: BatchDevice): string | null {
  const { agent } = device;
  if (agent === null) return null;
  const attempts = agent.attempts === 1 ? "1 attempt" : `${agent.attempts} attempts`;
  switch (agent.status) {
    case "queued":
      return "Waiting for an agent";
    case "working":
      return `${agent.tierLabel} · attempt ${agent.attempts}`;
    case "checking":
      return `${agent.tierLabel} · checking its work`;
    case "done":
      return `Done by ${agent.tierLabel} in ${attempts}`;
    case "failed":
      return `Agents gave up at ${agent.tierLabel} after ${attempts}`;
    case "stopped":
      return "Agent stopped";
  }
}

export interface RuleTally {
  readonly pass: number;
  readonly fail: number;
  readonly waived: number;
}

/** How many devices pass, fail and are exempt from each rule, by rule id. */
export function tallyRules(devices: ReadonlyArray<BatchDevice>): ReadonlyMap<string, RuleTally> {
  const tallies = new Map<string, { pass: number; fail: number; waived: number }>();
  for (const device of devices) {
    for (const rule of device.rules) {
      const tally = tallies.get(rule.ruleId) ?? { pass: 0, fail: 0, waived: 0 };
      tally[rule.outcome] += 1;
      tallies.set(rule.ruleId, tally);
    }
  }
  return tallies;
}

/** `Sensor panel A` → `sensor-panel-a`, the name a panel's or rule's files go by. */
export function slugOf(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
}

/** Where a device's agent work stands, as the Agents view groups it. */
export type AgentStage = "working" | "checking" | "waiting" | "gaveUp" | "done" | "stopped";

const STAGE_OF: Record<BatchDeviceAgent["status"], AgentStage> = {
  queued: "waiting",
  working: "working",
  checking: "checking",
  done: "done",
  failed: "gaveUp",
  stopped: "stopped",
};

const agentStageOf = (agent: BatchDeviceAgent): AgentStage => STAGE_OF[agent.status];

export type RunTally = Readonly<Record<AgentStage, number>> & { readonly total: number };

/** A device with the agent work a run did on it. */
export type RunDevice = BatchDevice & { readonly agent: BatchDeviceAgent };

/** The devices handed to agents in one run. A device sent again later belongs to the later run. */
export const runDevices = (
  devices: ReadonlyArray<BatchDevice>,
  runId: string,
): ReadonlyArray<RunDevice> =>
  devices.filter((device): device is RunDevice => device.agent?.runId === runId);

export function tallyRun(devices: ReadonlyArray<RunDevice>): RunTally {
  const tally = { working: 0, checking: 0, waiting: 0, gaveUp: 0, done: 0, stopped: 0 };
  for (const device of devices) tally[agentStageOf(device.agent)] += 1;
  return { ...tally, total: devices.length };
}

/**
 * How many of the devices are at each tier, in the project's tier order: what a run costs turns
 * on how many needed more than the first.
 */
export function countByTier(
  devices: ReadonlyArray<RunDevice>,
  tierLabels: ReadonlyArray<string>,
): ReadonlyArray<{ readonly label: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const { agent } of devices) {
    counts.set(agent.tierLabel, (counts.get(agent.tierLabel) ?? 0) + 1);
  }
  const place = (label: string) => {
    const index = tierLabels.indexOf(label);
    return index === -1 ? tierLabels.length : index;
  };
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .toSorted((a, b) => place(a.label) - place(b.label));
}

/** The run's devices at one stage: those at work longest first, the rest by name. */
export function devicesAtStage(
  devices: ReadonlyArray<RunDevice>,
  stage: AgentStage,
): ReadonlyArray<RunDevice> {
  const at = devices.filter((device) => agentStageOf(device.agent) === stage);
  const turnStart = (device: RunDevice) => device.agent.steps.at(-1)?.startedAt ?? "";
  return stage === "working" || stage === "checking"
    ? at.toSorted((a, b) => turnStart(a).localeCompare(turnStart(b)) || byName(a, b))
    : at.toSorted(byName);
}

/** "42s", "2m 05s", "1h 03m": how long something took, or has taken so far. */
export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return hours === 0
    ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
    : `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** From the first turn to the last one's end. Null for work that never got a turn. */
export function agentWorkedMs(agent: BatchDeviceAgent): number | null {
  const first = agent.steps[0];
  const ended = agent.steps.at(-1)?.finishedAt ?? agent.finishedAt;
  return first === undefined || ended === null
    ? null
    : Date.parse(ended) - Date.parse(first.startedAt);
}
