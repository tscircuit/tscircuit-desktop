/**
 * tscircuit batch: rules are requirements every device in scope must meet. A rule lives in the
 * project as `rules/<id>/`: what it asks, who it applies to, and optionally a script that checks
 * a built board's circuit JSON, so hundreds of devices can be held to it without reading each.
 */
import {
  BATCH_MAX_RULES,
  type BatchRule,
  BatchRuleScope,
  type BatchRuleScope as RuleScope,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const RULES_DIRECTORY = "rules";
export const MAX_RULES = BATCH_MAX_RULES;
const DETAIL_MAX_LENGTH = 400;
const MAX_PROBLEMS_PER_DEVICE = 20;

export const isRuleId = (name: string): boolean => /^[a-z0-9][a-z0-9-]{0,62}$/.test(name);

export const ruleFilePaths = (id: string) => {
  const directory = `${RULES_DIRECTORY}/${id}`;
  return {
    directory,
    definition: `${directory}/rule.json`,
    requirement: `${directory}/requirement.md`,
    check: `${directory}/check.ts`,
  };
};

const RuleDefinition = Schema.Struct({
  title: Schema.optional(Schema.String),
  scope: Schema.optional(BatchRuleScope),
  waivers: Schema.optional(
    Schema.Array(Schema.Struct({ deviceId: Schema.String, reason: Schema.String })),
  ),
});
type RuleDefinition = typeof RuleDefinition.Type;

const decodeDefinition = Schema.decodeUnknownOption(Schema.fromJsonString(RuleDefinition));

const clampText = (text: string, maxLength: number) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;

/** A rule from its files. A missing or damaged rule.json reads as a rule for every device. */
export function describeRule(input: {
  readonly id: string;
  readonly definition: string | null;
  readonly requirement: string | null;
  readonly hasCheck: boolean;
  readonly checkFailure: string | null;
}): BatchRule {
  const stated: RuleDefinition =
    input.definition === null
      ? {}
      : (Option.getOrUndefined(decodeDefinition(input.definition)) ?? {});
  return {
    id: input.id,
    title: clampText(stated.title?.trim() || input.id, 120),
    requirement: clampText(input.requirement?.trim() ?? "", 8_000),
    scope: stated.scope ?? { kind: "all" },
    hasCheck: input.hasCheck,
    checkFailure: input.checkFailure,
    waivers: (stated.waivers ?? [])
      .filter((waiver) => waiver.deviceId !== "")
      .map((waiver) => ({
        deviceId: clampText(waiver.deviceId, 512),
        reason: clampText(waiver.reason, DETAIL_MAX_LENGTH),
      })),
  };
}

export function ruleAppliesTo(
  scope: RuleScope,
  device: { readonly id: string; readonly tags: ReadonlyArray<string> },
): boolean {
  switch (scope.kind) {
    case "all":
      return true;
    case "tags":
      return scope.tags.some((tag) => device.tags.includes(tag));
    case "devices":
      return scope.deviceIds.includes(device.id);
  }
}

export const waiverReason = (rule: BatchRule, deviceId: string): string | null =>
  rule.waivers.find((waiver) => waiver.deviceId === deviceId)?.reason ?? null;

/** Starts the file a new rule's check is written in, with the shape a check must have. */
export const CHECK_TEMPLATE = `// A check gets one built board's circuit JSON and returns what is wrong with it.
// Return a list of problems, one string each. An empty list means the board meets the rule.
export default function check(circuitJson: any[], device: { id: string; name: string; tags: string[] }): string[] {
  return [];
}
`;

const RESULT_MARKER = "@@tscircuit-batch-check ";

/**
 * The script that runs checks, as one process for many rules and devices. Each result is one
 * marked line, so whatever a check prints on its own is never read as a result.
 */
export const CHECK_RUNNER_SOURCE = `// tscircuit batch: runs rule checks. Written by the app each time, so changes here are lost.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const input = JSON.parse(readFileSync(process.argv[2], "utf8"));
const emit = (result) => process.stdout.write("\\n${RESULT_MARKER}" + JSON.stringify(result) + "\\n");
const text = (value) => String(value?.message ?? value);

for (const rule of input.rules) {
  let check;
  try {
    const loaded = await import(pathToFileURL(rule.check).href);
    check = loaded.default ?? loaded.check;
    if (typeof check !== "function") throw new Error("check.ts has no default export function.");
  } catch (error) {
    emit({ ruleId: rule.id, failure: text(error) });
    continue;
  }
  for (const device of input.devices) {
    if (!device.ruleIds.includes(rule.id)) continue;
    try {
      const circuitJson = JSON.parse(readFileSync(device.circuitJson, "utf8"));
      const found = await check(circuitJson, { id: device.id, name: device.name, tags: device.tags });
      const problems =
        found == null || found === true ? [] : found === false ? ["The check failed."] : [found].flat().map(text);
      emit({ ruleId: rule.id, deviceId: device.id, problems });
    } catch (error) {
      emit({ ruleId: rule.id, deviceId: device.id, problems: ["The check stopped with an error: " + text(error)] });
    }
  }
}
`;

export interface CheckRunnerInput {
  readonly rules: ReadonlyArray<{ readonly id: string; readonly check: string }>;
  readonly devices: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly tags: ReadonlyArray<string>;
    readonly circuitJson: string;
    readonly ruleIds: ReadonlyArray<string>;
  }>;
}

const RunnerResult = Schema.Union([
  Schema.Struct({
    ruleId: Schema.String,
    deviceId: Schema.String,
    problems: Schema.Array(Schema.String),
  }),
  Schema.Struct({ ruleId: Schema.String, failure: Schema.String }),
]);
const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(RunnerResult));

export interface CheckResults {
  /** Keyed by rule id, then device id: what the check found. An empty detail is a pass. */
  readonly found: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
  /** Rules whose check could not be loaded at all, with why. */
  readonly failures: ReadonlyMap<string, string>;
}

export function parseCheckOutput(stdout: string): CheckResults {
  const found = new Map<string, Map<string, string | null>>();
  const failures = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    if (!line.startsWith(RESULT_MARKER)) continue;
    const result = Option.getOrUndefined(decodeResult(line.slice(RESULT_MARKER.length)));
    if (result === undefined) continue;
    if ("failure" in result) {
      failures.set(result.ruleId, clampText(result.failure.trim(), DETAIL_MAX_LENGTH));
      continue;
    }
    const problems = result.problems.map((problem) => problem.trim()).filter(Boolean);
    const shown = problems.slice(0, MAX_PROBLEMS_PER_DEVICE).join("; ");
    const more = problems.length - MAX_PROBLEMS_PER_DEVICE;
    const byDevice = found.get(result.ruleId) ?? new Map<string, string | null>();
    byDevice.set(
      result.deviceId,
      problems.length === 0
        ? null
        : clampText(more > 0 ? `${shown}; and ${more} more` : shown, DETAIL_MAX_LENGTH),
    );
    found.set(result.ruleId, byDevice);
  }
  return { found, failures };
}
