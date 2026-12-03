import type { BatchDevice, BatchRule } from "@t3tools/contracts";
import { BotIcon, CheckIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox, CheckboxMark } from "~/components/ui/checkbox";
import { Spinner } from "~/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { type DeviceFileSource, DeviceRender } from "./DeviceRender";
import {
  agentsGaveUp,
  agentSummary,
  deviceProblem,
  type DeviceStanding,
  deviceStanding,
  formatBoardSize,
  STANDING_LABEL,
} from "./devices.logic";

interface DeviceViewProps {
  readonly devices: ReadonlyArray<BatchDevice>;
  readonly rules: ReadonlyArray<BatchRule>;
  readonly selected: ReadonlySet<string>;
  /** A click picks a device; with shift held it picks everything up to the last one picked. */
  readonly onPick: (device: BatchDevice, range: boolean) => void;
  /** Shows the device's board in the Circuit tab. */
  readonly onOpen: (device: BatchDevice) => void;
  /** Goes to the thread the device's agent works in. */
  readonly onOpenAgent: (device: BatchDevice) => void;
}

const BADGE_VARIANT = {
  working: "info",
  building: "info",
  queued: "outline",
  failed: "error",
  stale: "warning",
  planned: "outline",
  unbuilt: "outline",
  passed: "success",
} as const satisfies Record<DeviceStanding, string>;

function standingText(device: BatchDevice, standing: DeviceStanding): string {
  if (standing === "working" && device.agent?.status === "queued") return "Waiting";
  if (standing !== "failed" || device.build.errorCount === 0) return STANDING_LABEL[standing];
  return device.build.errorCount === 1 ? "1 error" : `${device.build.errorCount} errors`;
}

function StandingBadge(props: { readonly device: BatchDevice }) {
  const standing = deviceStanding(props.device);
  return (
    <Badge variant={BADGE_VARIANT[standing]} size="sm">
      {standing === "building" || props.device.agent?.status === "checking" ? (
        <Spinner className="size-2.5" />
      ) : standing === "working" ? (
        <BotIcon aria-hidden />
      ) : null}
      {standing === "passed" ? <CheckIcon aria-hidden /> : null}
      {standingText(props.device, standing)}
    </Badge>
  );
}

/** Marks a device its agents could not get to pass. How far they got is a hover away. */
function GaveUpBadge(props: { readonly device: BatchDevice }) {
  if (!agentsGaveUp(props.device)) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="outline" size="sm" />}>
        <BotIcon aria-hidden />
        Gave up
      </TooltipTrigger>
      <TooltipPopup side="bottom">{agentSummary(props.device)}</TooltipPopup>
    </Tooltip>
  );
}

/** A card is narrow, so its badges may wrap; a list row stays one line high. */
function DeviceBadges(props: { readonly device: BatchDevice; readonly wrap: boolean }) {
  return (
    <span className={cn("flex items-center gap-1", props.wrap && "flex-wrap")}>
      <StandingBadge device={props.device} />
      <GaveUpBadge device={props.device} />
    </span>
  );
}

/** What a card says under the name: the board's size and part count, once it has been built. */
function boardFacts(device: BatchDevice): string {
  const facts: string[] = [];
  if (device.build.board !== null) facts.push(formatBoardSize(device.build.board));
  if (device.build.componentCount !== null && device.build.componentCount > 0) {
    facts.push(
      device.build.componentCount === 1 ? "1 part" : `${device.build.componentCount} parts`,
    );
  }
  if (device.quantity !== null) facts.push(`×${device.quantity}`);
  return facts.join(" · ");
}

const pickOnKey = (
  event: KeyboardEvent,
  device: BatchDevice,
  props: Pick<DeviceViewProps, "onPick" | "onOpen">,
) => {
  if (event.target !== event.currentTarget) return;
  if (event.key === " ") {
    event.preventDefault();
    props.onPick(device, event.shiftKey);
  } else if (event.key === "Enter") {
    event.preventDefault();
    props.onOpen(device);
  }
};

function CardButton(props: {
  readonly label: string;
  readonly hint: string;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="glass"
            aria-label={props.label}
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              props.onClick();
            }}
          >
            {props.children}
          </Button>
        }
      />
      <TooltipPopup side="bottom">{props.hint}</TooltipPopup>
    </Tooltip>
  );
}

function DeviceButtons(
  props: Pick<DeviceViewProps, "onOpen" | "onOpenAgent"> & { readonly device: BatchDevice },
) {
  const { device } = props;
  return (
    <span className="flex items-center gap-1">
      {device.agent?.threadId ? (
        <CardButton
          label={`Open the agent's thread for ${device.name}`}
          hint="Open its agent's thread"
          onClick={() => props.onOpenAgent(device)}
        >
          <BotIcon />
        </CardButton>
      ) : null}
      <CardButton
        label={`Open ${device.name}`}
        hint="Open in the Circuit tab"
        onClick={() => props.onOpen(device)}
      >
        <SquareArrowOutUpRightIcon />
      </CardButton>
    </span>
  );
}

/** The line under a device's name: its agent's state, else what is wrong, else its facts. */
function deviceNote(device: BatchDevice, rules: ReadonlyArray<BatchRule>) {
  const agent = agentSummary(device);
  if (agent !== null && deviceStanding(device) === "working") {
    return { text: agent, tone: "plain" as const };
  }
  // What is wrong, not who gave up on it: that is what somebody has to act on.
  const problem =
    deviceProblem(device, rules) ?? (agentsGaveUp(device) ? device.agent?.summary : null) ?? null;
  if (problem !== null) return { text: problem, tone: "problem" as const };
  const facts = boardFacts(device);
  return {
    text: facts || device.description || (device.planned ? "Waiting for a design" : device.id),
    tone: "plain" as const,
  };
}

function DeviceCard(
  props: Pick<DeviceViewProps, "onPick" | "onOpen" | "onOpenAgent" | "rules"> & {
    readonly device: BatchDevice;
    readonly selected: boolean;
    readonly source: DeviceFileSource;
  },
) {
  const { device, selected } = props;
  const note = deviceNote(device, props.rules);
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={0}
      data-device-id={device.id}
      className={cn(
        "group relative flex cursor-pointer select-none flex-col overflow-hidden rounded-lg border bg-card text-left outline-none transition-shadow [contain-intrinsic-size:auto_12rem] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        selected ? "border-primary ring-1 ring-primary" : "border-border/70 hover:border-border",
      )}
      onClick={(event) => props.onPick(device, event.shiftKey)}
      onDoubleClick={() => props.onOpen(device)}
      onKeyDown={(event) => pickOnKey(event, device, props)}
    >
      <DeviceRender
        className="aspect-4/3 w-full"
        source={props.source}
        image={device.build.image}
        revision={device.build.imageRevision}
        planned={device.planned}
        outdated={device.build.stale}
      />
      <span
        className={cn(
          "absolute start-2 top-2 transition-opacity",
          selected
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
        )}
      >
        <CheckboxMark checked={selected} />
      </span>
      <span className="absolute end-1.5 top-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <DeviceButtons device={device} onOpen={props.onOpen} onOpenAgent={props.onOpenAgent} />
      </span>
      <div className="flex min-w-0 flex-col gap-1 px-2.5 pt-2 pb-2.5">
        <span className="truncate font-medium text-sm">{device.name}</span>
        <DeviceBadges device={device} wrap />
        <span
          className={cn(
            "line-clamp-2 text-2xs leading-snug",
            note.tone === "problem" ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {note.text}
        </span>
      </div>
    </div>
  );
}

export function DeviceGrid(props: DeviceViewProps & { readonly source: DeviceFileSource }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        role="listbox"
        aria-multiselectable
        aria-label="Devices"
        className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2.5 p-3"
      >
        {props.devices.map((device) => (
          <DeviceCard
            key={device.id}
            device={device}
            rules={props.rules}
            selected={props.selected.has(device.id)}
            source={props.source}
            onPick={props.onPick}
            onOpen={props.onOpen}
            onOpenAgent={props.onOpenAgent}
          />
        ))}
      </div>
    </div>
  );
}

export function DeviceList(
  props: DeviceViewProps & {
    readonly allSelected: boolean;
    readonly onToggleAll: () => void;
  },
) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <Checkbox
                aria-label="Select every device shown"
                checked={props.allSelected}
                onCheckedChange={props.onToggleAll}
              />
            </TableHead>
            <TableHead>Device</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Board</TableHead>
            <TableHead>Tags</TableHead>
            <TableHead className="w-full">Notes</TableHead>
            <TableHead className="w-14" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {props.devices.map((device) => {
            const selected = props.selected.has(device.id);
            const note = deviceNote(device, props.rules);
            return (
              <TableRow
                key={device.id}
                tabIndex={0}
                aria-selected={selected}
                data-device-id={device.id}
                data-state={selected ? "selected" : undefined}
                className="group cursor-pointer select-none"
                onClick={(event) => props.onPick(device, event.shiftKey)}
                onDoubleClick={() => props.onOpen(device)}
                onKeyDown={(event) => pickOnKey(event, device, props)}
              >
                <TableCell>
                  <CheckboxMark checked={selected} />
                </TableCell>
                <TableCell className="max-w-56">
                  <span className="block truncate font-medium text-sm">{device.name}</span>
                </TableCell>
                <TableCell>
                  <DeviceBadges device={device} wrap={false} />
                </TableCell>
                <TableCell>
                  <span className="text-muted-foreground tabular-nums">{boardFacts(device)}</span>
                </TableCell>
                <TableCell>
                  <span className="flex gap-1">
                    {device.tags.slice(0, 4).map((tag) => (
                      <Badge key={tag} variant="secondary" size="sm">
                        {tag}
                      </Badge>
                    ))}
                  </span>
                </TableCell>
                <TableCell className="max-w-0 w-full">
                  <span
                    className={cn(
                      "block truncate",
                      note.tone === "problem"
                        ? "text-destructive-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {note.text}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                    <DeviceButtons
                      device={device}
                      onOpen={props.onOpen}
                      onOpenAgent={props.onOpenAgent}
                    />
                  </span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
