/**
 * tscircuit batch: the files the app keeps in a project folder.
 *
 * `tscircuit.batch.json` is the project's own: its model tiers and how many builds and agents
 * run at once. It is meant to be committed. `.tscircuit-batch/` is the app's: what it knows about
 * each device's last build and agent, so a restart does not forget them. It ignores itself in git.
 */
import {
  BatchBuildProblem,
  BatchDeviceAgent,
  BatchDeviceRuleResult,
  BatchTier,
  IsoDateTime,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const BATCH_MANIFEST_FILE = "tscircuit.batch.json";
export const BATCH_STATE_DIRECTORY = ".tscircuit-batch";
export const BATCH_STATE_FILE = `${BATCH_STATE_DIRECTORY}/state.json`;

export const PersistedBuild = Schema.Struct({
  status: Schema.Literals(["passed", "failed", "cancelled"]),
  /** The device's sources when the build started. "unknown" for a build the app did not run. */
  fingerprint: Schema.String,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  durationMs: Schema.NullOr(Schema.Number),
  /** When the build's circuit JSON was written, to notice a newer build made outside the app. */
  outputWrittenAt: Schema.NullOr(Schema.Number),
  errorCount: Schema.Number,
  warningCount: Schema.Number,
  problems: Schema.Array(BatchBuildProblem),
  failure: Schema.NullOr(Schema.String),
  image: Schema.NullOr(Schema.String),
  imageRevision: Schema.NullOr(Schema.String),
  board: Schema.NullOr(
    Schema.Struct({ widthMm: Schema.Number, heightMm: Schema.Number, layers: Schema.Number }),
  ),
  componentCount: Schema.NullOr(Schema.Number),
});
export type PersistedBuild = typeof PersistedBuild.Type;

/** A check's result, with what it was checked against, so a newer build or check retires it. */
const PersistedRuleResult = Schema.Struct({
  ...BatchDeviceRuleResult.fields,
  /** When the circuit JSON it read was written. */
  outputWrittenAt: Schema.Number,
  /** The check script it ran, by content. */
  checkVersion: Schema.String,
});
export type PersistedRuleResult = typeof PersistedRuleResult.Type;

/** A device's agent work as it ended. What an agent is doing while it works is never saved. */
const { activity: _activity, ...persistedAgentFields } = BatchDeviceAgent.fields;

const PersistedDevice = Schema.Struct({
  build: Schema.optional(PersistedBuild),
  agent: Schema.optional(Schema.Struct(persistedAgentFields)),
  rules: Schema.optional(Schema.Array(PersistedRuleResult)),
});
export type PersistedDevice = typeof PersistedDevice.Type;

const PersistedState = Schema.Struct({
  version: Schema.Literal(1),
  devices: Schema.Record(Schema.String, PersistedDevice),
});

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(PersistedState));

/** A state file that is missing, from another version, or damaged reads as an empty one. */
export const readPersistedDevices = (text: string | null): Map<string, PersistedDevice> =>
  new Map(
    text === null ? [] : Object.entries(Option.getOrUndefined(decodeState(text))?.devices ?? {}),
  );

export const writePersistedDevices = (devices: ReadonlyMap<string, PersistedDevice>): string =>
  formatJsonFile({ version: 1, devices: Object.fromEntries(devices) });

const BatchManifest = Schema.Struct({
  tiers: Schema.optional(Schema.Array(BatchTier)),
  buildConcurrency: Schema.optional(Schema.Number),
  agentConcurrency: Schema.optional(Schema.Number),
  buildTimeoutMinutes: Schema.optional(Schema.Number),
  agentTimeoutMinutes: Schema.optional(Schema.Number),
});
export type BatchManifest = typeof BatchManifest.Type;

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(BatchManifest));

export const readManifest = (text: string | null): BatchManifest =>
  text === null ? {} : (Option.getOrUndefined(decodeManifest(text)) ?? {});

export const formatJsonFile = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Changes some fields of a JSON object file and keeps the rest, including fields this build does
 * not know. A field set to null is removed; one left undefined is not touched. Text that is not a
 * JSON object is replaced: it could not be read either.
 */
export function patchJsonObjectFile(
  text: string | null,
  patch: Readonly<Record<string, unknown>>,
): string {
  let current: Record<string, unknown> = {};
  if (text !== null) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        current = { ...parsed };
      }
    } catch {
      current = {};
    }
  }
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete current[field];
    else current[field] = value;
  }
  return formatJsonFile(current);
}

const wholeNumberBetween = (value: number | undefined, minimum: number, maximum: number) =>
  value !== undefined && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, Math.floor(value)))
    : null;

/** How many builds of one project run at once: the manifest's number, else half the machine's cores. */
export const buildConcurrencyOf = (manifest: BatchManifest, cpuCount: number): number =>
  wholeNumberBetween(manifest.buildConcurrency, 1, 32) ??
  Math.min(4, Math.max(1, Math.floor(cpuCount / 2)));

export const agentConcurrencyOf = (manifest: BatchManifest): number =>
  wholeNumberBetween(manifest.agentConcurrency, 1, 32) ?? 4;

export const buildTimeoutMinutesOf = (manifest: BatchManifest): number =>
  wholeNumberBetween(manifest.buildTimeoutMinutes, 1, 240) ?? 20;

/** How long one agent turn on a device may take before it is stopped and counted as a failure. */
export const agentTimeoutMinutesOf = (manifest: BatchManifest): number =>
  wholeNumberBetween(manifest.agentTimeoutMinutes, 1, 600) ?? 45;
