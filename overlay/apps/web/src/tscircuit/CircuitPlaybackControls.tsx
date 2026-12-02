import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { SavedCircuitBuild } from "./savedCircuitBuild";

export function CircuitPlaybackControls(props: {
  readonly steps: ReadonlyArray<SavedCircuitBuild>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly visible: boolean;
  readonly loading: boolean;
}) {
  const { visible, selectedId, loading } = props;
  const onSelect = useStableCallback(props.onSelect);
  const [playing, setPlaying] = useState(false);
  const snapshots = props.steps.filter((step) => step.at !== null);
  // The mutable disk output is useful in the picker, but is not an extra timeline
  // point when the CLI also retained timestamped snapshots.
  const timeline = snapshots.length === 0 ? props.steps : snapshots;
  const index = timeline.findIndex((step) => step.id === selectedId);
  const position = index < 0 ? timeline.length : index;
  const nextId = timeline[index + 1]?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the discrete playhead on a timer while the visible panel is playing
  useEffect(() => {
    if (!playing || !visible || loading || selectedId === null || index < 0) return;
    const timer = window.setTimeout(() => {
      if (nextId === undefined) setPlaying(false);
      else onSelect(nextId);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [playing, visible, loading, selectedId, index, nextId, onSelect]);
  if (props.steps.length === 0) return null;
  const selected = props.steps.find((step) => step.id === selectedId);
  const time = selected?.at != null ? new Date(selected.at).toLocaleString() : null;
  const description = selected
    ? `${selected.label}${time === null ? "" : ` · ${time}`}`
    : props.selectedId === null
      ? "Live"
      : "Saved build unavailable";
  const playLabel =
    selectedId === null ? "Play" : index < 0 || nextId === undefined ? "Replay" : "Resume";
  const seek = (id: string | null) => {
    setPlaying(false);
    if (id !== selectedId) onSelect(id);
  };
  return (
    <div
      role="group"
      aria-label="Build history"
      className="flex shrink-0 flex-col gap-1 border-t px-2 py-2 text-xs"
    >
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          variant="ghost"
          aria-label={`${playing ? "Pause" : playLabel} playback`}
          onClick={() => {
            if (playing) setPlaying(false);
            else {
              if (index < 0 || nextId === undefined) onSelect(timeline[0]!.id);
              setPlaying(true);
            }
          }}
        >
          {playing ? <Pause /> : <Play />}
          {playing ? "Pause" : playLabel}
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Previous build"
          disabled={position === 0}
          onClick={() => seek(timeline[position - 1]?.id ?? null)}
        >
          <ChevronLeft />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Next build"
          disabled={selectedId === null}
          onClick={() => seek(timeline[position + 1]?.id ?? null)}
        >
          <ChevronRight />
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={props.selectedId === null}
          onClick={() => seek(null)}
        >
          Back to live
        </Button>
      </div>
      <div className="overflow-x-auto px-0.5">
        <div
          role="group"
          aria-label="Build timeline"
          className="relative flex w-full justify-between before:absolute before:inset-x-3 before:top-1/2 before:h-px before:bg-border"
          style={{ minWidth: (timeline.length + 1) * 24 }}
        >
          {[...timeline, null].map((step, index) => {
            const id = step?.id ?? null;
            const label = step === null ? "Live" : `Build ${index + 1}`;
            const active = selectedId === id;
            return (
              <Tooltip key={id ?? "live"}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={label}
                      aria-current={active ? "step" : undefined}
                      onClick={() => seek(id)}
                      className="group relative flex size-6 shrink-0 items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-2.5 rounded-full border border-muted-foreground bg-background group-hover:border-primary",
                          active && "size-3 border-primary bg-primary",
                        )}
                      />
                    </button>
                  }
                />
                <TooltipPopup>
                  {step?.at == null ? label : `${label} · ${new Date(step.at).toLocaleString()}`}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </div>
      </div>
      <select
        aria-label="Saved build"
        className="w-full min-w-0 rounded border border-input bg-background px-1 py-1"
        value={selectedId ?? "live"}
        onChange={(event) =>
          seek(event.currentTarget.value === "live" ? null : event.currentTarget.value)
        }
      >
        {selectedId !== null && selected === undefined ? (
          <option value={selectedId}>Saved build unavailable</option>
        ) : null}
        {props.steps.map((step) => (
          <option key={step.id} value={step.id}>
            {step.at === null ? "" : `${new Date(step.at).toLocaleString()} · `}
            {step.label}
          </option>
        ))}
        <option value="live">Live</option>
      </select>
      <span aria-live="polite" className="text-muted-foreground">
        {description}
      </span>
      <span className="text-muted-foreground">
        {timeline.length} saved {timeline.length === 1 ? "build" : "builds"} · seeking is read-only
      </span>
    </div>
  );
}
