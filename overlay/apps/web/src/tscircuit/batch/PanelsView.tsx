import type { BatchDevice } from "@t3tools/contracts";

import { Badge } from "~/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";

import { type DeviceFileSource, DeviceRender } from "./DeviceRender";
import {
  buildProblemSummary,
  deviceStanding,
  formatBoardSize,
  STANDING_LABEL,
} from "./devices.logic";

const BADGE_VARIANT = {
  working: "info",
  building: "info",
  queued: "outline",
  failed: "error",
  stale: "warning",
  planned: "outline",
  unbuilt: "outline",
  passed: "success",
} as const;

function PanelCard(props: {
  readonly panel: BatchDevice;
  readonly names: ReadonlyMap<string, string>;
  readonly source: DeviceFileSource;
  readonly onOpen: (panel: BatchDevice) => void;
}) {
  const { panel } = props;
  const standing = deviceStanding(panel);
  const problem = standing === "failed" ? buildProblemSummary(panel) : null;
  const contents = panel.panel;
  const size =
    contents !== null
      ? formatBoardSize({ widthMm: contents.widthMm, heightMm: contents.heightMm, layers: 1 })
      : panel.build.board !== null
        ? formatBoardSize(panel.build.board)
        : null;
  return (
    <li>
      <button
        type="button"
        className="flex w-full cursor-pointer flex-col overflow-hidden rounded-lg border border-border/70 bg-card text-left outline-none hover:border-border focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => props.onOpen(panel)}
      >
        <DeviceRender
          className="aspect-4/3 w-full"
          source={props.source}
          image={panel.build.image}
          revision={panel.build.imageRevision}
          planned={false}
          outdated={panel.build.stale}
        />
        <span className="flex min-w-0 flex-col gap-1 px-3 pt-2 pb-3">
          <span className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-medium text-sm">{panel.name}</span>
            <Badge variant={BADGE_VARIANT[standing]} size="sm">
              {standing === "building" ? <Spinner className="size-2.5" /> : null}
              {STANDING_LABEL[standing]}
            </Badge>
          </span>
          <span className="text-2xs text-muted-foreground">
            {[
              contents === null
                ? null
                : `${contents.boardCount} ${contents.boardCount === 1 ? "board" : "boards"}`,
              size,
            ]
              .filter(Boolean)
              .join(" · ") || panel.id}
          </span>
          {problem !== null ? (
            <span className="line-clamp-2 text-2xs text-destructive-foreground">{problem}</span>
          ) : contents !== null ? (
            <span className="line-clamp-2 text-2xs text-muted-foreground">
              {contents.items
                .map((item) => `${item.count}× ${props.names.get(item.deviceId) ?? item.deviceId}`)
                .join(", ")}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** The project's panels: boards that hold copies of its devices, ready to send to a fab. */
export function PanelsView(props: {
  readonly panels: ReadonlyArray<BatchDevice>;
  readonly devices: ReadonlyArray<BatchDevice>;
  readonly source: DeviceFileSource;
  readonly onOpen: (panel: BatchDevice) => void;
}) {
  if (props.panels.length === 0) {
    return (
      <Empty className="min-h-0 flex-1">
        <EmptyHeader>
          <EmptyTitle>No panels yet</EmptyTitle>
          <EmptyDescription>
            Pick built devices in the Devices view and choose Panelize. They are packed onto as many
            panels as their sizes need.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const names = new Map(props.devices.map((device) => [device.id, device.name]));
  const panels = props.panels.toSorted((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3 p-3">
        {panels.map((panel) => (
          <PanelCard
            key={panel.id}
            panel={panel}
            names={names}
            source={props.source}
            onOpen={props.onOpen}
          />
        ))}
      </ul>
    </div>
  );
}
