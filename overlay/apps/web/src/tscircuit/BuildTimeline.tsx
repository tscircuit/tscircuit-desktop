import { m } from "~/i18n/messages";
import { msg, T, useMessages } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject, SyntheticEvent } from "react";

import { toastManager } from "~/components/ui/toast";
import { LRUCache } from "~/lib/lruCache";

import { BuildTimeRuler, elapsedTime } from "./BuildTimeRuler";
import { sourceFilesystemHash } from "./builtCircuit";
import type { CircuitScreen } from "./circuitViews";
import { readBuiltCircuitJson } from "./projectFsMap";
import { readViewerCircuit } from "./readViewerCircuit";
import type { CompletedViewerRun } from "./runframeMessages";
import {
  buildsForView,
  listArchivedBuilds,
  rememberBuild,
  saveTimelineBuild,
  useTimelineStore,
  type TimelineBuild,
  type TimelineView,
  type ViewFingerprints,
} from "./timelineBuilds";
import { type RunFrameAction, useRunFrameController } from "./useRunFrameController";
import styles from "./buildTimeline.module.css";

type PreviewStatus = "loading" | "ready" | "failed";

type PreviewReport = {
  slot: number;
  id: string;
  status: PreviewStatus;
};

function HistoricalPreview({
  slot,
  build,
  cwd,
  environmentId,
  screen,
  shown,
  previewStatus,
  cache,
  report,
}: {
  slot: number;
  build: TimelineBuild;
  previewStatus: PreviewStatus;
  cache: LRUCache<string>;
  cwd: string;
  environmentId: EnvironmentId;
  screen: CircuitScreen;
  shown: boolean;
  report: (update: PreviewReport) => void;
}) {
  const resolveMessage = useMessages();
  const path = `timeline-${encodeURIComponent(build.id)}.circuit.json`;
  const { id: buildId, text: buildText } = build;
  const reportLoad = useEffectEvent(report);
  const [files, setFiles] = useState<{ id: string; fsMap: Record<string, string> } | null>(null);
  const fsMap = files?.id === buildId ? files.fsMap : null;
  const paintFrame = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel outstanding browser paint callbacks when the preview unmounts
  useEffect(
    () => () => {
      if (paintFrame.current !== null) cancelAnimationFrame(paintFrame.current);
      paintFrame.current = null;
    },
    [],
  );
  const dispatch = (action: RunFrameAction) => {
    if (action.file !== path) return;
    if (
      action.type === "circuit_rendered" &&
      action.renderFinished &&
      paintFrame.current === null
    ) {
      // Give the iframe a paint before uncovering it.
      paintFrame.current = requestAnimationFrame(() => {
        paintFrame.current = requestAnimationFrame(() => {
          paintFrame.current = null;
          report({ slot, id: build.id, status: "ready" });
        });
      });
    }
    if (action.type === "run_failed" || (action.type === "run_completed" && action.failed)) {
      if (paintFrame.current !== null) cancelAnimationFrame(paintFrame.current);
      paintFrame.current = null;
      report({ slot, id: build.id, status: "failed" });
    }
  };
  const { frameRef, frame, status } = useRunFrameController({
    fsMap,
    mainComponentPath: path,
    screen,
    dispatch,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the target snapshot into the hidden reusable viewer
  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const text =
          buildText ??
          cache.get(buildId) ??
          (await readBuiltCircuitJson(environmentId, cwd, buildId, abort.signal));
        if (!text || !Array.isArray(JSON.parse(text))) {
          if (!abort.signal.aborted) reportLoad({ slot, id: buildId, status: "failed" });
          return;
        }
        if (!abort.signal.aborted) {
          cache.set(buildId, text, text.length * 2);
          setFiles({ id: buildId, fsMap: { [path]: text } });
        }
      } catch {
        if (!abort.signal.aborted) reportLoad({ slot, id: buildId, status: "failed" });
      }
    };
    void load();
    return () => abort.abort();
  }, [buildId, buildText, cwd, environmentId, path, slot, cache]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward the frame's handshake timeout to the timeline
  useEffect(() => {
    if (status === "failed") report({ slot, id: build.id, status: "failed" });
  }, [status, build.id, slot, report]);

  return (
    <div
      data-build-id={build.id}
      data-preview-status={previewStatus}
      className={`absolute inset-0 bg-background ${shown ? "" : "opacity-0 pointer-events-none"}`}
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
  entryFile: string | null;
  view: TimelineView | null;
  visible: boolean;
}) {
  const { environmentId, cwd, scope, outputPath, entryFile, view, visible } = input;
  const key = JSON.stringify([scope, outputPath]);
  const [archives, setArchives] = useState<{ key: string; list: readonly TimelineBuild[] } | null>(
    null,
  );
  const session = useTimelineStore((state) => state.builds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- query saved build history while the viewer timeline is available
  useEffect(() => {
    if (!visible || !cwd || !entryFile) return;
    const abort = new AbortController();
    const cached = new Map<string, ViewFingerprints>();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const list = await listArchivedBuilds({
          environmentId,
          cwd,
          outputPath,
          entryFile,
          signal: abort.signal,
          cached,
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
  }, [visible, environmentId, cwd, outputPath, entryFile, key]);

  const retained = archives?.key === key ? archives.list : [];
  if (view === null) return [];
  const liveBuilds = session.filter((build) => build.scope === scope);
  const snapshot = ({ at, fingerprints }: TimelineBuild) =>
    JSON.stringify([at, fingerprints.pcb, fingerprints.schematic]);
  const liveSnapshots = new Set(liveBuilds.map(snapshot));
  // A newly saved copy must not replace the in-memory keyframe or its rendered iframe.
  const builds = [
    ...retained.filter((build) => !liveSnapshots.has(snapshot(build))),
    ...liveBuilds,
  ].sort((a, b) => a.at - b.at);
  return buildsForView(builds, view);
}

export function useRecordTimelineBuild(input: {
  scope: string;
  environmentId: EnvironmentId;
  cwd: string | undefined;
  entryFile: string | null;
  source: string | CompletedViewerRun | null;
  frameRef: RefObject<HTMLIFrameElement | null>;
  targetOrigin: string;
}) {
  const { scope, environmentId, cwd, entryFile, source, frameRef, targetOrigin } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records successful results from the live iframe, cancelling reads on a revision change
  useEffect(() => {
    if (!source || !cwd || !entryFile) return;
    const record = (text: string, sourceHash?: string) => {
      const build = rememberBuild(scope, text, sourceHash);
      if (!build) return;
      void saveTimelineBuild({ environmentId, cwd, entryFile, build }).catch(() => {
        toastManager.add({
          type: "error",
          title: m(msg("Could not save build history")),
          description: m(msg("This keyframe is available in the current session.")),
        });
      });
    };
    if (typeof source === "string") {
      record(source);
      return;
    }
    const viewer = frameRef.current?.contentWindow;
    if (!viewer) return;
    const abort = new AbortController();
    void readViewerCircuit(viewer, targetOrigin, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted && Array.isArray(data))
          record(JSON.stringify(data), sourceFilesystemHash(source.fsMap));
      })
      .catch(() => {});
    return () => abort.abort();
  }, [scope, environmentId, cwd, entryFile, source, frameRef, targetOrigin]);
}

type TimelineCursor = {
  id: string;
  at: number;
  fingerprint: string | null;
  offset: number;
};

function cursorIndex(steps: readonly TimelineBuild[], screen: TimelineView, cursor: TimelineCursor) {
  const index = steps.findIndex((step) => step.id === cursor.id);
  if (index !== -1) return index;

  // An evicted session build can reappear under its saved path.
  const saved = steps.findIndex(
    (step) => step.at === cursor.at && step.fingerprints[screen] === cursor.fingerprint,
  );
  if (saved !== -1) return saved;

  // If the build has gone, stay in history rather than jumping to a newer revision.
  return Math.max(0, steps.findLastIndex((step) => step.at < cursor.at));
}

export function BuildTimeline(props: {
  id: string;
  open: boolean;
  cwd: string;
  environmentId: EnvironmentId;
  steps: readonly TimelineBuild[];
  screen: TimelineView;
}) {
  const resolveMessage = useMessages();
  const { cwd, environmentId, steps, screen } = props;
  const { open } = props;
  const [cursor, setCursor] = useState<TimelineCursor | null>(null);
  if (!open && cursor !== null) setCursor(null);
  const last = Math.max(0, steps.length - 1);
  const index = cursor === null ? last : cursorIndex(steps, screen, cursor);
  const position = Math.max(0, Math.min(last, index + (cursor?.offset ?? 0)));

  // History can gain older entries during a scrub. Keep the fraction relative
  // to the nearest build so the ruler and the visible preview stay together.
  const seek = (value: number) => {
    const nearest = Math.round(value);
    const step = steps[nearest];
    if (!step) return;
    setCursor({
      id: step.id,
      at: step.at,
      fingerprint: step.fingerprints[screen],
      offset: value - nearest,
    });
  };

  const atLive = index === last;
  const selected = steps[index];
  const selectedTime = selected && !atLive ? elapsedTime(selected.at - steps[0]!.at) : "Live";
  const [previews, setPreviews] = useState<
    readonly {
      slot: number;
      build: TimelineBuild;
      status: PreviewStatus;
    }[]
  >([]);
  const [cache] = useState(() => new LRUCache<string>(32, 16 * 1024 * 1024));
  const [shown, setShown] = useState<number | null>(null);
  const report = ({ slot, id, status }: PreviewReport) => {
    setPreviews((current) =>
      current.map((preview) =>
        preview.slot === slot &&
        preview.build.id === id &&
        preview.status !== "failed" &&
        preview.status !== status
          ? { ...preview, status }
          : preview,
      ),
    );
  };
  // Live uses completed snapshots too, so rebuilding cannot clear the visible board.
  const selectedPreview = previews.find((preview) => preview.build.id === selected?.id);
  const selectedStatus = selectedPreview?.status;
  const nextShown = !selected
    ? null
    : selectedPreview?.status === "ready"
      ? selectedPreview.slot
      : shown;
  if (nextShown !== shown) setShown(nextShown);

  // Fill the hidden buffer, never replacing the board currently on screen.
  // A running render finishes before this buffer accepts the newest scrub target.
  const adjacentIndex = atLive ? last - 1 : index === 0 ? 1 : index - 1;
  const targets = [selected, ...(open ? [steps[adjacentIndex]] : [])].filter(
    (build): build is TimelineBuild => build !== undefined,
  );
  const target = targets.find(
    (build) => !previews.some((preview) => preview.build.id === build.id),
  );
  if (target && !previews.some((preview) => preview.status === "loading")) {
    const reusable = previews.find((preview) => preview.slot !== nextShown);
    const slot = reusable?.slot ?? previews.length;
    setPreviews([
      ...previews.filter((preview) => preview.slot !== slot),
      { slot, build: target, status: "loading" },
    ]);
  }

  const positions = steps.map((_, index) => index);
  const finishScrub = (event: SyntheticEvent<HTMLInputElement>) => {
    if (Math.round(event.currentTarget.valueAsNumber) === last) setCursor(null);
  };
  return (
    <>
      {previews
        .toSorted((a, b) => a.slot - b.slot)
        .map(({ slot, build, status }) => (
          <HistoricalPreview
            key={slot}
            slot={slot}
            build={build}
            cwd={cwd}
            environmentId={environmentId}
            screen={screen}
            shown={nextShown === slot && status === "ready"}
            previewStatus={status}
            cache={cache}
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
            <button type="button" disabled={atLive} onClick={() => setCursor(null)}>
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
                    seek(event.currentTarget.valueAsNumber);
                  }}
                  onPointerUp={finishScrub}
                  onKeyUp={finishScrub}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const direction = event.key === "ArrowRight" ? 1 : -1;
                    seek(Math.max(0, Math.min(last, index + direction)));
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
