/**
 * tscircuit batch: the Agents view. A run hands many devices to agents at once, so this shows
 * the run as a whole, then what each agent is on right now, what is waiting for one, and how
 * every device's work went, tier by tier.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  BatchAgentStep,
  BatchDevice,
  BatchSnapshot,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import {
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  HandIcon,
  SquareArrowOutUpRightIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CollapsibleSectionHeader } from "~/components/ui/collapsible-section-header";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";

import { type DeviceFileSource, DeviceRender } from "./DeviceRender";
import {
  type AgentStage,
  agentWorkedMs,
  countByTier,
  deviceProblem,
  devicesAtStage,
  formatDuration,
  type RunDevice,
  runDevices,
  type RunTally,
  tallyRun,
} from "./devices.logic";

type AgentRun = NonNullable<BatchSnapshot["agents"]["run"]>;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A clock that counts up from `since` while `live`, written past React so nothing re-renders. */
function Elapsed(props: { readonly since: string; readonly until: string | null }) {
  const from = Date.parse(props.since);
  const until = props.until === null ? null : Date.parse(props.until);
  return (
    <span
      ref={tickTextContent((now) => formatDuration((until ?? now) - from), until === null)}
      className="tabular-nums"
    />
  );
}

const SEGMENTS = [
  { stage: "done", className: "bg-success" },
  { stage: "gaveUp", className: "bg-destructive" },
  { stage: "stopped", className: "bg-muted-foreground/50" },
  { stage: "checking", className: "bg-info" },
  { stage: "working", className: "bg-info" },
] as const satisfies ReadonlyArray<{ readonly stage: AgentStage; readonly className: string }>;

/** The run in one line: how much of it is done, failing, at work and still waiting. */
export function RunBar(props: {
  readonly run: AgentRun;
  readonly tally: RunTally;
  readonly busy: boolean;
  readonly onStop: () => void;
  /** Absent in the Agents view itself, which is where it leads. */
  readonly onSeeAgents?: (() => void) | undefined;
  /** Puts a finished run's summary away. Absent where the summary is the view's own heading. */
  readonly onDismiss?: (() => void) | undefined;
}) {
  const { run, tally } = props;
  const active = run.finishedAt === null;
  const atWork = tally.working + tally.checking;
  const parts = [
    `${tally.done} of ${tally.total} done`,
    tally.gaveUp > 0 ? `${tally.gaveUp} gave up` : null,
    atWork > 0 ? `${atWork} working` : null,
    tally.waiting > 0 ? `${tally.waiting} waiting` : null,
    tally.stopped > 0 ? `${tally.stopped} stopped` : null,
  ].filter((part) => part !== null);
  return (
    <div
      role="status"
      className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-3 py-2 text-xs"
    >
      <div
        aria-hidden
        className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted-foreground/15"
      >
        {SEGMENTS.map(({ stage, className }) =>
          tally[stage] > 0 ? (
            <span key={stage} className={className} style={{ flexGrow: tally[stage] }} />
          ) : null,
        )}
        {tally.waiting > 0 ? <span style={{ flexGrow: tally.waiting }} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <BotIcon aria-hidden className="size-3.5" />
          {active ? "Agents at work" : "Agents finished"}
        </span>
        <span className="text-muted-foreground">{parts.join(" · ")}</span>
        <span className="text-muted-foreground">
          <Elapsed since={run.startedAt} until={run.finishedAt} />
        </span>
        <span className="ms-auto flex items-center gap-1">
          {props.onSeeAgents ? (
            <Button size="xs" variant="ghost-muted" onClick={props.onSeeAgents}>
              See agents
            </Button>
          ) : null}
          {active ? (
            <Button size="xs" variant="outline" disabled={props.busy} onClick={props.onStop}>
              <SquareIcon aria-hidden />
              Stop all
            </Button>
          ) : props.onDismiss ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Put this summary away"
              onClick={props.onDismiss}
            >
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </span>
      </div>
    </div>
  );
}

const STEP_BADGE = {
  working: "info",
  checking: "info",
  passed: "success",
  failed: "error",
  stopped: "outline",
} as const satisfies Record<BatchAgentStep["outcome"], string>;

const STEP_WORD: Record<BatchAgentStep["outcome"], string> = {
  working: "working",
  checking: "being checked",
  passed: "passed",
  failed: "did not pass",
  stopped: "stopped",
};

/** One chip per attempt, in order, so a device that moved up a tier shows where and why. */
function StepTrail(props: { readonly steps: ReadonlyArray<BatchAgentStep> }) {
  if (props.steps.length === 0) return null;
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1">
      {props.steps.map((step) => (
        <Badge key={step.startedAt} variant={STEP_BADGE[step.outcome]} size="sm">
          {step.outcome === "passed" ? (
            <CheckIcon aria-hidden />
          ) : step.outcome === "failed" ? (
            <XIcon aria-hidden />
          ) : step.outcome === "stopped" ? (
            <SquareIcon aria-hidden />
          ) : null}
          {step.tierLabel}
          <span className="sr-only">{STEP_WORD[step.outcome]}</span>
        </Badge>
      ))}
    </span>
  );
}

interface AgentActions {
  readonly environmentId: EnvironmentId;
  readonly source: DeviceFileSource;
  readonly busy: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenDevice: (device: BatchDevice) => void;
  readonly onStop: (deviceIds: ReadonlyArray<string>) => void;
}

/**
 * One agent at work: its device, tier and turn, and the line the server reads of what it is doing.
 * An agent held up by a question only a person can answer says so here.
 */
function AgentLane(props: AgentActions & { readonly device: RunDevice }) {
  const { device } = props;
  const { agent } = device;
  const step = agent.steps.at(-1);
  const shell = useThreadShell(
    agent.threadId === null ? null : scopeThreadRef(props.environmentId, agent.threadId),
  );
  const needsApproval = shell?.hasPendingApprovals === true;
  const needsYou =
    agent.status === "working" && (needsApproval || shell?.hasPendingUserInput === true);

  return (
    <li
      className={cn(
        "flex min-w-0 gap-3 rounded-lg border bg-card p-2.5",
        needsYou ? "border-warning/60" : "border-border/60",
      )}
    >
      <button
        type="button"
        className="shrink-0 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={`Show ${device.name}`}
        onClick={() => props.onOpenDevice(device)}
      >
        <DeviceRender
          source={props.source}
          image={device.build.image}
          revision={device.build.imageRevision}
          planned={device.planned}
          outdated
          className="size-14 rounded-md"
        />
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium text-sm">{device.name}</span>
          <span className="ms-auto shrink-0 text-muted-foreground text-xs">
            {step === undefined ? null : <Elapsed since={step.startedAt} until={null} />}
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <StepTrail steps={agent.steps} />
          <span>
            {agent.purpose} · attempt {agent.attempts}
          </span>
        </div>
        <p
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-xs",
            needsYou ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {needsYou ? (
            <HandIcon aria-hidden className="size-3.5 shrink-0" />
          ) : agent.status === "checking" ? (
            <Spinner className="size-3.5 shrink-0" />
          ) : (
            <BotIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate">
            {needsYou
              ? needsApproval
                ? "Waiting for you to approve something"
                : "Waiting for your answer"
              : agent.status === "checking"
                ? "Building it and checking it against the rules"
                : (agent.activity ?? "Starting")}
          </span>
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between gap-1">
        <Button
          size="xs"
          variant={needsYou ? "outline" : "ghost-muted"}
          disabled={agent.threadId === null}
          onClick={() => agent.threadId !== null && props.onOpenThread(agent.threadId)}
        >
          <SquareArrowOutUpRightIcon aria-hidden />
          {needsYou ? "Answer" : "Open"}
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={props.busy}
          onClick={() => props.onStop([device.id])}
        >
          <SquareIcon aria-hidden />
          Stop
        </Button>
      </div>
    </li>
  );
}

const ROW_ICON: Record<Exclude<AgentStage, "working" | "checking">, ReactNode> = {
  waiting: <CircleDashedIcon aria-hidden className="size-3.5 text-muted-foreground" />,
  gaveUp: <XIcon aria-hidden className="size-3.5 text-destructive-foreground" />,
  done: <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />,
  stopped: <SquareIcon aria-hidden className="size-3.5 text-muted-foreground" />,
};

/** A device that is waiting or finished: one line, which opens to every attempt at it. */
function AgentRow(
  props: AgentActions & {
    readonly device: RunDevice;
    readonly stage: Exclude<AgentStage, "working" | "checking">;
    readonly problem: string | null;
  },
) {
  const { device, stage } = props;
  const { agent } = device;
  const [open, setOpen] = useState(false);
  const worked = agentWorkedMs(agent);
  const note =
    stage === "waiting"
      ? agent.purpose
      : stage === "gaveUp"
        ? (props.problem ?? agent.summary)
        : agent.summary;
  const hasSteps = agent.steps.length > 0;
  return (
    <li className="border-border/40 border-b last:border-b-0">
      {/* Beside the chat the panel is narrow: what went wrong then takes a line of its own. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-1 py-1.5 text-xs @3xl:flex-nowrap">
        <button
          type="button"
          disabled={!hasSteps}
          aria-expanded={hasSteps ? open : undefined}
          aria-label={`${open ? "Hide" : "Show"} each attempt at ${device.name}`}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-0"
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", open && "rotate-90")}
          />
        </button>
        {ROW_ICON[stage]}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground @3xl:w-40 @3xl:flex-none">
          {device.name}
        </span>
        <StepTrail steps={agent.steps} />
        <span
          className={cn(
            "order-last min-w-0 basis-full truncate ps-12 @3xl:order-none @3xl:flex-1 @3xl:basis-0 @3xl:ps-0",
            stage === "gaveUp" ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {note}
        </span>
        {worked === null ? null : (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {formatDuration(worked)}
          </span>
        )}
        {stage === "waiting" ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Take ${device.name} out of the queue`}
            disabled={props.busy}
            onClick={() => props.onStop([device.id])}
          >
            <XIcon aria-hidden />
          </Button>
        ) : (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Open the thread ${device.name}'s agent worked in`}
            disabled={agent.threadId === null}
            onClick={() => agent.threadId !== null && props.onOpenThread(agent.threadId)}
          >
            <SquareArrowOutUpRightIcon aria-hidden />
          </Button>
        )}
      </div>
      {open && hasSteps ? (
        <ol className="mb-2 ms-8 flex flex-col gap-1 border-border/60 border-s ps-3 text-xs">
          {agent.steps.map((step, index) => (
            <li key={step.startedAt} className="flex min-h-6 min-w-0 items-center gap-2">
              <span className="shrink-0 text-muted-foreground tabular-nums">{index + 1}.</span>
              <span className="shrink-0 font-medium text-foreground">{step.tierLabel}</span>
              <span className="min-w-0 flex-1 text-muted-foreground">
                {step.problem ??
                  (step.outcome === "passed" ? "Built and passed" : null) ??
                  STEP_WORD[step.outcome]}
              </span>
              <span className="shrink-0 text-muted-foreground">
                <Elapsed since={step.startedAt} until={step.finishedAt} />
              </span>
              {/* The row's own button opens the thread its last turns ran in. */}
              <span className="flex w-6 shrink-0 items-center justify-center">
                {step.threadId !== null && step.threadId !== agent.threadId ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Open the ${step.tierLabel} agent's thread`}
                    onClick={() => step.threadId !== null && props.onOpenThread(step.threadId)}
                  >
                    <SquareArrowOutUpRightIcon aria-hidden />
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/** Long groups show their first rows; the rest are one click away, not rendered up front. */
const GROUP_PAGE = 50;

const GROUP_TITLE: Record<Exclude<AgentStage, "working" | "checking">, string> = {
  waiting: "Waiting for an agent",
  gaveUp: "Gave up",
  done: "Done",
  stopped: "Stopped",
};

function AgentGroup(
  props: AgentActions & {
    readonly stage: Exclude<AgentStage, "working" | "checking">;
    readonly devices: ReadonlyArray<RunDevice>;
    readonly rules: BatchSnapshot["rules"];
    /** What still has to be dealt with opens; what is settled or only waiting stays folded. */
    readonly startOpen: boolean;
    /** A few words on the group as a whole, beside its count. */
    readonly note?: string | undefined;
    readonly accessory?: ReactNode;
  },
) {
  const [expanded, setExpanded] = useState(props.startOpen);
  const [limit, setLimit] = useState(GROUP_PAGE);
  if (props.devices.length === 0) return null;
  const { stage, devices, rules, startOpen: _startOpen, note, accessory, ...actions } = props;
  return (
    <section className="flex flex-col">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={expanded}
            tone={stage === "gaveUp" ? "emphasized" : "muted"}
            variant="panel"
            accessory={
              <span className="flex shrink-0 items-baseline gap-3 tabular-nums">
                {note ? <span className="font-normal">{note}</span> : null}
                {devices.length}
              </span>
            }
            onClick={() => setExpanded((current) => !current)}
          >
            {GROUP_TITLE[stage]}
          </CollapsibleSectionHeader>
        </div>
        {accessory}
      </div>
      {expanded ? (
        <>
          <ul className="flex flex-col ps-1">
            {devices.slice(0, limit).map((device) => (
              <AgentRow
                key={device.id}
                {...actions}
                device={device}
                stage={stage}
                problem={stage === "gaveUp" ? deviceProblem(device, rules) : null}
              />
            ))}
          </ul>
          {devices.length > limit ? (
            <div className="ps-8 pt-1">
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => setLimit((current) => current + GROUP_PAGE)}
              >
                Show {Math.min(GROUP_PAGE, devices.length - limit)} more of {devices.length - limit}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function AgentsView(
  props: AgentActions & {
    readonly devices: ReadonlyArray<BatchDevice>;
    readonly agents: BatchSnapshot["agents"];
    readonly rules: BatchSnapshot["rules"];
    readonly tiers: BatchSnapshot["tiers"];
    readonly onStopAll: () => void;
    /** Hands the devices their agents gave up on to agents again, a tier up if the user likes. */
    readonly onSendAgain: (deviceIds: ReadonlyArray<string>) => void;
  },
) {
  const { devices, agents, rules, tiers, onStopAll, onSendAgain, ...actions } = props;
  const { run } = agents;
  if (run === null) {
    return (
      <Empty className="min-h-0 flex-1">
        <EmptyHeader>
          <EmptyTitle>No agents at work</EmptyTitle>
          <EmptyDescription>
            Pick devices in Devices and send them to agents. Each device gets an agent of its own,
            and what every one of them is on shows here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const inRun = runDevices(devices, run.id);
  const tally = tallyRun(inRun);
  const atWork = [...devicesAtStage(inRun, "working"), ...devicesAtStage(inRun, "checking")];
  const gaveUp = devicesAtStage(inRun, "gaveUp");
  const done = devicesAtStage(inRun, "done");
  const tierLabels = tiers.map((tier) => tier.label);
  // With one tier there is nothing to tell apart.
  const byTier = (among: ReadonlyArray<RunDevice>) =>
    tiers.length < 2
      ? undefined
      : countByTier(among, tierLabels)
          .map(({ label, count }) => `${label} ${count}`)
          .join(" · ");
  const atWorkByTier = byTier(atWork);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RunBar run={run} tally={tally} busy={actions.busy} onStop={onStopAll} />
      <div className="@container flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {atWork.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h3 className="flex items-baseline justify-between px-1 font-medium text-foreground text-xs">
              Working now
              <span className="font-normal text-muted-foreground tabular-nums">
                {atWorkByTier ? `${atWorkByTier} · ` : null}
                {atWork.length} of {plural(agents.concurrency, "agent", "agents")}
              </span>
            </h3>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-2">
              {atWork.map((device) => (
                <AgentLane key={device.id} {...actions} device={device} />
              ))}
            </ul>
          </section>
        ) : null}
        <AgentGroup
          {...actions}
          stage="gaveUp"
          devices={gaveUp}
          rules={rules}
          startOpen
          accessory={
            gaveUp.length > 0 && run.finishedAt !== null ? (
              <Button
                size="xs"
                variant="outline"
                disabled={actions.busy}
                onClick={() => onSendAgain(gaveUp.map((device) => device.id))}
              >
                Send again…
              </Button>
            ) : null
          }
        />
        <AgentGroup
          {...actions}
          stage="waiting"
          devices={devicesAtStage(inRun, "waiting")}
          rules={rules}
          startOpen={tally.waiting <= 8}
        />
        <AgentGroup
          {...actions}
          stage="done"
          devices={done}
          rules={rules}
          startOpen={run.finishedAt !== null && tally.done <= 8}
          note={byTier(done)}
        />
        <AgentGroup
          {...actions}
          stage="stopped"
          devices={devicesAtStage(inRun, "stopped")}
          rules={rules}
          startOpen={false}
        />
      </div>
    </div>
  );
}
