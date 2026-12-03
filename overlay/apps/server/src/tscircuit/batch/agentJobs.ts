/**
 * tscircuit batch: what a device's agent is asked, and what happens when its work does not
 * build. Each device gets an agent of its own on the cheapest model tier; a device that still
 * fails after a tier's attempts moves up to the next, so only the hard ones reach the top.
 */
import type { BatchBuildProblem, BatchTier, ModelSelection } from "@t3tools/contracts";

/** One rung of the ladder a device climbs, with the model that works at it. */
export interface AgentTier {
  /** Null for the chat's own model, used when the project has no tiers. */
  readonly id: string | null;
  readonly label: string;
  readonly modelSelection: ModelSelection;
  readonly maxAttempts: number;
}

const WITHOUT_TIERS_ATTEMPTS = 2;

/**
 * The rungs a device may use, starting at `startTierId` or the cheapest. A project with no tiers
 * uses the chat's own model. Null when the named tier does not exist.
 */
export function ladderFrom(input: {
  readonly tiers: ReadonlyArray<BatchTier>;
  readonly startTierId: string | undefined;
  readonly chatModel: ModelSelection;
}): ReadonlyArray<AgentTier> | null {
  if (input.tiers.length === 0) {
    if (input.startTierId !== undefined) return null;
    return [
      {
        id: null,
        label: "Chat model",
        modelSelection: input.chatModel,
        maxAttempts: WITHOUT_TIERS_ATTEMPTS,
      },
    ];
  }
  const start =
    input.startTierId === undefined
      ? 0
      : input.tiers.findIndex((tier) => tier.id === input.startTierId);
  if (start < 0) return null;
  return input.tiers.slice(start).map((tier) => ({
    id: tier.id,
    label: tier.label,
    modelSelection: {
      instanceId: tier.instanceId,
      model: tier.model,
      ...(tier.options === undefined ? {} : { options: tier.options }),
    },
    maxAttempts: tier.maxAttempts,
  }));
}

export type AgentStep =
  | { readonly kind: "retry" }
  | { readonly kind: "escalate"; readonly tierIndex: number }
  | { readonly kind: "give-up" };

/** What to do after an attempt whose result does not pass, given how many this tier has had. */
export function stepAfterFailure(
  ladder: ReadonlyArray<AgentTier>,
  position: { readonly tierIndex: number; readonly attemptsAtTier: number },
): AgentStep {
  const tier = ladder[position.tierIndex];
  if (tier !== undefined && position.attemptsAtTier < tier.maxAttempts) return { kind: "retry" };
  return position.tierIndex + 1 < ladder.length
    ? { kind: "escalate", tierIndex: position.tierIndex + 1 }
    : { kind: "give-up" };
}

export type AgentGoal =
  | { readonly kind: "design" }
  | { readonly kind: "fix" }
  | { readonly kind: "instructions"; readonly text: string }
  | { readonly kind: "rule"; readonly title: string; readonly requirement: string };

/** A few words for a card: what the agent was asked to do. */
export function goalLabel(goal: AgentGoal): string {
  switch (goal.kind) {
    case "design":
      return "Design";
    case "fix":
      return "Fix build";
    case "rule":
      return `Rule: ${goal.title}`.slice(0, 120);
    case "instructions": {
      const line = goal.text.trim().split("\n")[0] ?? "";
      return line.length <= 60 ? line || "Change" : `${line.slice(0, 59)}…`;
    }
  }
}

export interface AgentDevice {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** Its brief, relative to the project folder. Null when it has none. */
  readonly briefPath: string | null;
}

const goalText = (goal: AgentGoal): string => {
  switch (goal.kind) {
    case "design":
      return "Design this device. Its board file is a placeholder: replace it with the real board.";
    case "fix":
      return "This device does not pass yet. Fix its board so it builds without errors and meets the project's rules.";
    case "instructions":
      return goal.text.trim();
    case "rule":
      return `Make this device meet the rule "${goal.title}":\n${goal.requirement.trim()}`;
  }
};

/** What was wrong after the last attempt, for the next one to read. */
export function failureFeedback(input: {
  readonly problems: ReadonlyArray<BatchBuildProblem>;
  readonly errorCount: number;
  readonly failure: string | null;
  readonly ruleFailures: ReadonlyArray<{ readonly title: string; readonly detail: string | null }>;
  readonly errorsFile: string | null;
}): string {
  const lines: string[] = [];
  if (input.failure !== null) lines.push(`The build did not finish: ${input.failure}`);
  if (input.errorCount > 0) {
    lines.push(`The build has ${input.errorCount} ${input.errorCount === 1 ? "error" : "errors"}:`);
    for (const problem of input.problems) lines.push(`- ${problem.kind}: ${problem.message}`);
    const more = input.errorCount - input.problems.length;
    if (more > 0 && input.errorsFile !== null)
      lines.push(`- and ${more} more in ${input.errorsFile}`);
  }
  for (const rule of input.ruleFailures) {
    lines.push(`The rule "${rule.title}" does not hold${rule.detail ? `: ${rule.detail}` : "."}`);
  }
  return lines.join("\n");
}

/**
 * The message a device's agent gets. It names one device and one job, so a small model can do it
 * without the chat's history. `feedback` is what the last build and checks found wrong.
 */
export function devicePrompt(input: {
  readonly device: AgentDevice;
  readonly goal: AgentGoal;
  readonly feedback: string | null;
  /** True for the first message a new agent gets, which has to carry everything. */
  readonly fresh: boolean;
  /** The project's rules this device is held to, beyond the one the job may be about. */
  readonly rules: ReadonlyArray<{ readonly title: string; readonly requirement: string }>;
}): string {
  if (!input.fresh && input.feedback !== null) {
    return [
      "That did not pass yet.",
      input.feedback,
      `Fix ${input.device.id}, then end your turn. It is built and checked again when you do.`,
    ].join("\n\n");
  }
  const { device } = input;
  const about = [
    `Device: ${device.name} (${device.id})`,
    ...(device.description === null ? [] : [`What it is: ${device.description}`]),
    ...(device.briefPath === null ? [] : [`Its brief: ${device.briefPath}. Read it first.`]),
  ].join("\n");
  return [
    "You are working on one device in a tscircuit project that holds many. Other agents are working on the other devices right now.",
    about,
    goalText(input.goal),
    ...(input.rules.length === 0
      ? []
      : [
          [
            "The project's rules for this device. It is checked against them:",
            ...input.rules.map((rule) => `- ${rule.title}: ${rule.requirement.trim()}`),
          ].join("\n"),
        ]),
    ...(input.feedback === null ? [] : [`What is wrong with it now:\n${input.feedback}`]),
    [
      "Rules for this job:",
      `- Change only ${device.id} and files in its own folder. Shared files belong to every device.`,
      "- Use the tscircuit skill for footprints, parts and layout.",
      `- Check your work with \`tsci build ${device.id}\` and read the errors it reports.`,
      "- Do not start other agents, and do not commit.",
      "- Nobody is watching this thread, so do not ask questions. Where the brief leaves something open, decide, and say what you assumed in your last line.",
      "- When the build has no errors, end your turn with one line saying what you did. The device is then built and checked again, and you hear back if anything is still wrong.",
    ].join("\n"),
  ].join("\n\n");
}

export interface SettledJob {
  readonly deviceId: string;
  readonly name: string;
  readonly outcome: "done" | "failed" | "stopped";
  readonly tierLabel: string;
  readonly attempts: number;
  readonly summary: string | null;
}

const MAX_LISTED = 40;

/** The one message the chat gets when every device it sent out has ended, however it ended. */
export function settledReport(jobs: ReadonlyArray<SettledJob>): {
  readonly summary: string;
  readonly outcome: "completed" | "failed" | "cancelled";
  readonly text: string;
} {
  const done = jobs.filter((job) => job.outcome === "done");
  const failed = jobs.filter((job) => job.outcome === "failed");
  const stopped = jobs.filter((job) => job.outcome === "stopped");
  const count = (items: ReadonlyArray<unknown>, word: string) => `${items.length} ${word}`;
  const summary = [
    count(done, "passing"),
    ...(failed.length > 0 ? [count(failed, "failed")] : []),
    ...(stopped.length > 0 ? [count(stopped, "stopped")] : []),
  ].join(", ");

  const byTier = new Map<string, number>();
  for (const job of done) byTier.set(job.tierLabel, (byTier.get(job.tierLabel) ?? 0) + 1);
  const lines = [
    `The device agents you started have all ended: ${summary} of ${jobs.length}.`,
    ...(byTier.size > 0
      ? [
          `Passing, by the tier that finished them: ${[...byTier].map(([tier, total]) => `${tier} ${total}`).join(", ")}.`,
        ]
      : []),
  ];
  const list = (title: string, items: ReadonlyArray<SettledJob>) => {
    if (items.length === 0) return;
    lines.push(`${title}:`);
    for (const job of items.slice(0, MAX_LISTED)) {
      lines.push(
        `- ${job.deviceId} (${job.tierLabel}, ${job.attempts} attempts)${job.summary ? `: ${job.summary}` : ""}`,
      );
    }
    if (items.length > MAX_LISTED)
      lines.push(`- and ${items.length - MAX_LISTED} more; batch_devices lists them`);
  };
  list("Failed", failed);
  list("Stopped", stopped);
  lines.push(
    failed.length > 0
      ? "Tell the user the result. Do not start the failed ones again unless they ask: every tier already tried."
      : "Tell the user the result.",
  );
  return {
    summary: `Device agents: ${summary}`,
    outcome:
      failed.length > 0 ? "failed" : stopped.length === jobs.length ? "cancelled" : "completed",
    text: lines.join("\n"),
  };
}
