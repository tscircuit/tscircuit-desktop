import { useMessages, msg, T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { RefObject } from "react";

import { BuildTimeRuler, elapsedTime } from "./BuildTimeRuler";
import { sourceFilesystemHash } from "./builtCircuit";
import type { CircuitScreen } from "./circuitViews";
import { readBuiltCircuitJson } from "./projectFsMap";
import { readViewerCircuit } from "./readViewerCircuit";
import type { CompletedViewerRun } from "./runframeMessages";
import {
  listArchivedBuilds,
  rememberBuild,
  useTimelineStore,
  type TimelineBuild,
} from "./timelineBuilds";
import { type RunFrameAction, useRunFrameController } from "./useRunFrameController";
import styles from "./buildTimeline.module.css";

type PreviewStatus = "loading" | "ready" | "failed";

function HistoricalPreview({
  build,
  cwd,
  environmentId,
  screen,
  shown,
  report,
}: {
  build: TimelineBuild;
  cwd: string;
  environmentId: EnvironmentId;
  screen: CircuitScreen;
  shown: boolean;
  report: (id: string, status: PreviewStatus) => void;
}) {
  const resolveMessage = useMessages();
  const path = "timeline.circuit.json";
  const [fsMap, setFsMap] = useState<Record<string, string> | null>(null);
  const dispatch = (action: RunFrameAction) => {
    if (action.type === "circuit_rendered" && action.renderFinished) report(build.id, "ready");
    if (action.type === "run_failed" || (action.type === "run_completed" && action.failed)) {
      report(build.id, "failed");
    }
  };
  const { frameRef, frame, status } = useRunFrameController({
    fsMap,
    mainComponentPath: path,
    screen,
    dispatch,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load this archived build into its own frame once
  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const text =
          build.text ?? (await readBuiltCircuitJson(environmentId, cwd, build.id, abort.signal));
        if (!text || !Array.isArray(JSON.parse(text))) {
          if (!abort.signal.aborted) report(build.id, "failed");
          return;
        }
        if (!abort.signal.aborted) setFsMap({ [path]: text });
      } catch {
        if (!abort.signal.aborted) report(build.id, "failed");
      }
    };
    void load();
    return () => abort.abort();
  }, [build, cwd, environmentId, report]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward the frame's handshake timeout to the timeline
  useEffect(() => {
    if (status === "failed") report(build.id, "failed");
  }, [status, build.id, report]);

  return (
    <div
      className={`absolute inset-0 bg-background ${shown ? "" : "invisible pointer-events-none"}`}
      inert={!shown}
    >
      <iframe
        ref={frameRef}
        src={frame.src}
        sandbox={frame.sandbox}
        title={resolveMessage(msg("Saved build preview"))}
        className="size-full border-0"
      />
    </div>
  );
}

export function useTimelineSteps(input: {
  environmentId: EnvironmentId;
  cwd: string | undefined;
  scope: string;
  outputPath: string | null;
  visible: boolean;
}) {
  const { environmentId, cwd, scope, outputPath, visible } = input;
  const key = JSON.stringify([scope, outputPath]);
  const [archives, setArchives] = useState<{ key: string; list: readonly TimelineBuild[] } | null>(
    null,
  );
  const session = useTimelineStore((state) => state.builds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- query retained CLI build directories while its PCB toolbar is visible
  useEffect(() => {
    if (!visible || !cwd || !outputPath) return;
    const abort = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const list = await listArchivedBuilds({
          environmentId,
          cwd,
          outputPath,
          signal: abort.signal,
        });
        if (!abort.signal.aborted)
          setArchives((old) =>
            old?.key === key &&
            old.list.length === list.length &&
            old.list.every((b, i) => b.id === list[i]?.id)
              ? old
              : { key, list },
          );
      } catch {
        /* Keep the last successful listing. */
      }
      pending = false;
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, [visible, environmentId, cwd, outputPath, key]);

  const retained = archives?.key === key ? archives.list : [];
  return [...retained, ...session.filter((build) => build.scope === scope)].sort(
    (a, b) => a.at - b.at,
  );
}

function snapToBuild(positions: readonly number[], value: number, width: number) {
  // Match the ruler's 9px inset and keep a free interval even between dense markers.
  const radius = (8 / width) * (positions.at(-1) ?? 0);
  const marker = positions.find((point, index) => {
    const previous = positions[index - 1] ?? -Infinity;
    const next = positions[index + 1] ?? Infinity;
    return Math.abs(value - point) <= Math.min(radius, (point - previous) / 3, (next - point) / 3);
  });
  return marker ?? value;
}

export function BuildTimeline(props: {
  id: string;
  open: boolean;
  scope: string;
  cwd: string;
  environmentId: EnvironmentId;
  steps: readonly TimelineBuild[];
  screen: CircuitScreen;
  source: string | CompletedViewerRun | null;
  frameRef: RefObject<HTMLIFrameElement | null>;
  targetOrigin: string;
  visible: boolean;
}) {
  const resolveMessage = useMessages();
  const { scope, cwd, environmentId, steps, screen, source, frameRef, targetOrigin, visible } =
    props;
  const { open } = props;
  const [cursor, setCursor] = useState<{ id: string; fraction: number } | null>(null);
  if (!open && cursor !== null) setCursor(null);
  const index = cursor ? steps.findIndex((b) => b.id === cursor.id) : -1;
  const selected = steps[index];
  const selectedTime = selected ? elapsedTime(selected.at - steps[0]!.at) : "Live";
  const [previews, setPreviews] = useState<
    readonly { build: TimelineBuild; status: PreviewStatus }[]
  >([]);
  const [shown, setShown] = useState<string | null>(null);
  const report = (id: string, status: PreviewStatus) => {
    setPreviews((current) =>
      current.map((preview) =>
        preview.build.id === id && preview.status !== "failed" ? { ...preview, status } : preview,
      ),
    );
  };
  if (selected && previews.at(-1)?.build.id !== selected.id) {
    const next = previews.find(({ build }) => build.id === selected.id) ?? {
      build: selected,
      status: "loading" as const,
    };
    const recent = previews.filter(({ build }) => build.id !== selected.id);
    // Keep the current image and the most recent other frame while the target loads.
    const keep = new Set([shown, recent.findLast(({ build }) => build.id !== shown)?.build.id]);
    setPreviews([...recent.filter(({ build }) => keep.has(build.id)), next]);
  }
  const selectedStatus = previews.find(({ build }) => build.id === selected?.id)?.status;
  const nextShown = !selected || !open ? null : selectedStatus === "ready" ? selected.id : shown;
  if (nextShown !== shown) setShown(nextShown);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records successful results from the live iframe, cancelling reads on a revision change
  useEffect(() => {
    if (!source) return;
    if (typeof source === "string") {
      rememberBuild(scope, source);
      return;
    }
    const viewer = frameRef.current?.contentWindow;
    if (!viewer) return;
    const abort = new AbortController();
    void readViewerCircuit(viewer, targetOrigin, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted && Array.isArray(data))
          rememberBuild(scope, JSON.stringify(data), sourceFilesystemHash(source.fsMap));
      })
      .catch(() => {});
    return () => abort.abort();
  }, [scope, source, frameRef, targetOrigin]);

  if (!visible) return null;
  const positions = steps.map((_, index) => index);
  const last = positions.at(-1) ?? 0;
  const start = positions[index] ?? last;
  const end = positions[index + 1] ?? last;
  const position = selected && cursor ? start + (end - start) * cursor.fraction : last;
  const seek = (value: number) => {
    const i = positions.findLastIndex((point) => point <= value);
    const build = steps[i];
    const from = positions[i] ?? 0;
    const to = positions[i + 1] ?? last;
    setCursor(
      build && value < last ? { id: build.id, fraction: (value - from) / (to - from) } : null,
    );
  };
  return (
    <>
      {previews
        .toSorted((a, b) => a.build.id.localeCompare(b.build.id))
        .map(({ build, status }) => (
          <HistoricalPreview
            key={build.id}
            build={build}
            cwd={cwd}
            environmentId={environmentId}
            screen={screen}
            shown={open && nextShown === build.id && status === "ready"}
            report={report}
          />
        ))}
      <div id={props.id} className={`${styles.timeline} select-none text-xs`} data-open={open}>
        <div className={styles.body} inert={!open} aria-hidden={!open}>
          <div className="flex items-center gap-3">
            <span className="mr-auto">{selectedTime}</span>
            {selected && selectedStatus !== "ready" && (
              <span role="status">
                {selectedStatus === "failed"
                  ? resolveMessage(msg("Build unavailable"))
                  : resolveMessage(msg("Loading build…"))}
              </span>
            )}
            <button type="button" disabled={!selected} onClick={() => setCursor(null)}>
              <T>Back to live</T>
            </button>
          </div>
          {steps.length ? (
            <>
              <div className={styles.ruler}>
                <BuildTimeRuler
                  times={steps.map((build) => build.at)}
                  positions={positions}
                  position={position}
                  selectedIndex={index}
                />
                <input
                  className={styles.slider}
                  type="range"
                  aria-label={resolveMessage(msg("Scrub builds"))}
                  min={0}
                  max={last}
                  step="any"
                  value={position}
                  aria-valuetext={selectedTime}
                  onChange={(event) => {
                    const { valueAsNumber, clientWidth } = event.currentTarget;
                    seek(snapToBuild(positions, valueAsNumber, Math.max(1, clientWidth - 18)));
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const next =
                      (index < 0 ? steps.length - 1 : index) +
                      (event.key === "ArrowRight" ? 1 : -1);
                    seek(positions[Math.max(0, next)] ?? last);
                  }}
                />
              </div>
            </>
          ) : (
            <p>
              <T>No completed builds for this file yet.</T>
            </p>
          )}
        </div>
      </div>
    </>
  );
}
