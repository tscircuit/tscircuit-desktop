/**
 * tscircuit batch: what an agent is told about a project's devices. A chat's agent works with
 * hundreds of them, so each is one short line: where it stands and, when something is wrong,
 * what. Anything more it reads from the device's files.
 */
import {
  type BatchDevice,
  batchDeviceStanding,
  type BatchDeviceStanding,
  type BatchSnapshot,
} from "@t3tools/contracts";

export const AGENT_DEVICE_STATES = [
  "planned",
  "unbuilt",
  "out-of-date",
  "building",
  "working",
  "failing",
  "passing",
] as const;
export type AgentDeviceState = (typeof AGENT_DEVICE_STATES)[number];

const STATE_OF: Record<BatchDeviceStanding, AgentDeviceState> = {
  working: "working",
  building: "building",
  queued: "building",
  failed: "failing",
  stale: "out-of-date",
  planned: "planned",
  unbuilt: "unbuilt",
  passed: "passing",
};

const agentDeviceState = (device: BatchDevice): AgentDeviceState =>
  STATE_OF[batchDeviceStanding(device)];

export interface DeviceLine {
  readonly id: string;
  readonly name: string;
  readonly kind: BatchDevice["kind"];
  readonly state: AgentDeviceState;
  readonly note?: string;
  readonly tags?: ReadonlyArray<string>;
}

const side = (millimetres: number) => String(Math.round(millimetres * 10) / 10);

function noteFor(
  device: BatchDevice,
  state: AgentDeviceState,
  ruleTitles: ReadonlyMap<string, string>,
): string | undefined {
  const { build, agent } = device;
  const parts: string[] = [];
  if (state === "working" && agent !== null) {
    parts.push(
      `${agent.purpose}: ${agent.status} on ${agent.tierLabel}, attempt ${agent.attempts}`,
    );
  }
  if (state === "failing") {
    if (build.failure !== null) parts.push(build.failure);
    else if (build.errorCount > 0) {
      const first = build.problems[0]?.message ?? "";
      const more = build.errorCount - 1;
      parts.push(
        `${build.errorCount} build ${build.errorCount === 1 ? "error" : "errors"}: ${first}` +
          (more > 0 && build.outputDirectory !== null
            ? ` (the rest: ${build.outputDirectory}/errors.json)`
            : ""),
      );
    }
    for (const rule of device.rules) {
      if (rule.outcome !== "fail") continue;
      parts.push(
        `Rule "${ruleTitles.get(rule.ruleId) ?? rule.ruleId}" not met: ${rule.detail ?? ""}`,
      );
    }
  }
  if (state === "passing" && build.board !== null) {
    parts.push(
      `${side(build.board.widthMm)} × ${side(build.board.heightMm)} mm` +
        (build.componentCount === null ? "" : `, ${build.componentCount} parts`),
    );
  }
  if (device.panel !== null) parts.push(`${device.panel.boardCount} boards`);
  if (agent !== null && agent.status === "failed" && state !== "passing") {
    parts.push(`Agents gave up at ${agent.tierLabel} after ${agent.attempts} attempts`);
  }
  if (device.planned && !device.hasBrief) parts.push("No brief yet");
  return parts.length === 0 ? undefined : parts.join(". ");
}

const ruleTitlesOf = (snapshot: BatchSnapshot) =>
  new Map(snapshot.rules.map((rule) => [rule.id, rule.title]));

function deviceLine(device: BatchDevice, ruleTitles: ReadonlyMap<string, string>): DeviceLine {
  const state = agentDeviceState(device);
  const note = noteFor(device, state, ruleTitles);
  return {
    id: device.id,
    name: device.name,
    kind: device.kind,
    state,
    ...(note === undefined ? {} : { note }),
    ...(device.tags.length === 0 ? {} : { tags: device.tags }),
  };
}

export interface DeviceFilter {
  readonly state?: AgentDeviceState | undefined;
  readonly tag?: string | undefined;
}

const matches = (device: BatchDevice, filter: DeviceFilter) =>
  (filter.state === undefined || agentDeviceState(device) === filter.state) &&
  (filter.tag === undefined || device.tags.includes(filter.tag));

export function devicesView(
  snapshot: BatchSnapshot,
  input: DeviceFilter & { readonly limit: number; readonly offset: number },
) {
  const ruleTitles = ruleTitlesOf(snapshot);
  const counts = Object.fromEntries(AGENT_DEVICE_STATES.map((state) => [state, 0])) as Record<
    AgentDeviceState,
    number
  >;
  for (const device of snapshot.devices) counts[agentDeviceState(device)] += 1;
  const matching = snapshot.devices.filter((device) => matches(device, input));
  const page = matching.slice(input.offset, input.offset + input.limit);
  return {
    total: snapshot.devices.length,
    counts,
    devices: page.map((device) => deviceLine(device, ruleTitles)),
    more: Math.max(0, matching.length - input.offset - page.length),
    tiers: snapshot.tiers.map((tier) => ({
      id: tier.id,
      label: tier.label,
      model: tier.model,
      maxAttempts: tier.maxAttempts,
    })),
    rules: snapshot.rules.map((rule) => ({
      id: rule.id,
      title: rule.title,
      hasCheck: rule.hasCheck,
      failing: snapshot.devices.filter((device) =>
        device.rules.some((result) => result.ruleId === rule.id && result.outcome === "fail"),
      ).length,
      ...(rule.checkFailure === null ? {} : { checkFailure: rule.checkFailure }),
    })),
    agents: snapshot.agents,
    ...(snapshot.toolchain.status === "missing"
      ? {
          problem:
            "tsci was not found for this project, so nothing can be built. Install tscircuit in it.",
        }
      : {}),
  };
}

/** The devices a tool call means: the ones it names, or every one a filter picks. */
export function devicesFor(
  snapshot: BatchSnapshot,
  input: DeviceFilter & { readonly deviceIds?: ReadonlyArray<string> | undefined },
): ReadonlyArray<string> {
  if (input.deviceIds !== undefined) return input.deviceIds;
  return snapshot.devices.filter((device) => matches(device, input)).map((device) => device.id);
}

/** One line for each named device, in the order named. Ids that name nothing are left out. */
export function linesFor(snapshot: BatchSnapshot, deviceIds: ReadonlyArray<string>): DeviceLine[] {
  const ruleTitles = ruleTitlesOf(snapshot);
  const byId = new Map(snapshot.devices.map((device) => [device.id, device]));
  return deviceIds.flatMap((id) => {
    const device = byId.get(id);
    return device === undefined ? [] : [deviceLine(device, ruleTitles)];
  });
}
