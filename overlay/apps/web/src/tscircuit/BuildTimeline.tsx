import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { observeResize } from "~/lib/observeResize";
import { BuildTimeRuler, buildPositions } from "./BuildTimeRuler";
import { highlightBuild } from "./buildHighlights";
import type { CircuitScreen } from "./circuitViews";
import { readBuiltCircuitJson } from "./projectFsMap";
import { readViewerCircuit } from "./readViewerCircuit";
import type { CompletedViewerRun } from "./runframeMessages";
import { listArchivedBuilds, rememberBuild, useTimelineStore, type TimelineBuild } from "./timelineBuilds";
import { useRunFrameController } from "./useRunFrameController";
import styles from "./buildTimeline.module.css";

const ignoreViewerEvent = () => {};

function HistoricalPreview({ text, screen }: { text: string; screen: CircuitScreen }) {
  const path = "timeline.circuit.json";
  const fsMap = { [path]: text };
  const { frameRef, frame, status } = useRunFrameController({
    fsMap, mainComponentPath: path, screen, dispatch: ignoreViewerEvent,
  });
  return <div className="absolute inset-0 bg-background">
    {status === "failed" ? <p role="status">Couldn’t load this build.</p> :
      <iframe ref={frameRef} src={frame.src} sandbox={frame.sandbox} title="Saved build preview" className="size-full border-0" />}
  </div>;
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
  const [archives, setArchives] = useState<{ key: string; list: readonly TimelineBuild[] } | null>(null);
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
        const list = await listArchivedBuilds({ environmentId, cwd, outputPath, signal: abort.signal });
        if (!abort.signal.aborted) setArchives((old) =>
          old?.key === key && old.list.length === list.length && old.list.every((b, i) => b.id === list[i]?.id)
            ? old : { key, list });
      } catch { /* Keep the last successful listing. */ }
      finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [visible, environmentId, cwd, outputPath, key]);


  const retained = archives?.key === key ? archives.list : [];
  return [...retained, ...session.filter((build) => build.scope === scope)].sort((a, b) => a.at - b.at);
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
  const { scope, cwd, environmentId, steps, screen, source, frameRef, targetOrigin, visible } = props;
  const { open } = props;
  const [highlights, setHighlights] = useState(false);
  const [cursor, setCursor] = useState<{ id: string; fraction: number } | null>(null);
  if (!open && cursor !== null) setCursor(null);
  const index = cursor ? steps.findIndex((b) => b.id === cursor.id) : -1;
  const selected = steps[index];
  const previous = highlights && index > 0 ? steps[index - 1] : undefined;
  const [preview, setPreview] = useState<{ id: string; text: string | null } | null>(null);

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
    void readViewerCircuit(viewer, targetOrigin, abort.signal).then((data) => {
      if (!abort.signal.aborted && Array.isArray(data)) rememberBuild(scope, JSON.stringify(data));
    }).catch(() => {});
    return () => abort.abort();
  }, [scope, source, frameRef, targetOrigin]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load just the selected artifact and optional comparison from the workspace
  useEffect(() => {
    if (!selected || !open) return;
    const abort = new AbortController();
    const read = (build: TimelineBuild) => build.text ??
      readBuiltCircuitJson(environmentId, cwd, build.id, abort.signal);
    void Promise.all([read(selected), previous ? read(previous) : null]).then(([text, base]) => {
      if (abort.signal.aborted) return;
      if (!text || !Array.isArray(JSON.parse(text))) throw new Error("Unreadable build");
      setPreview({ id: selected.id, text: base ? highlightBuild(text, base) : text });
    }).catch(() => {
      if (!abort.signal.aborted) setPreview({ id: selected.id, text: null });
    });
    return () => abort.abort();
  }, [open, selected, previous, environmentId, cwd]);

  const rulerRef = useRef<HTMLDivElement>(null);
  const [rulerWidth, setRulerWidth] = useState(640);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fit the time labels to the measured viewport
  useEffect(() => {
    const element = rulerRef.current;
    if (!element) return;
    const measure = () => setRulerWidth(element.clientWidth);
    measure();
    return observeResize([element], measure);
  }, [visible, steps.length > 0]);
  if (!visible) return null;
  const positions = buildPositions(steps);
  const start = positions[index] ?? steps.length;
  const end = positions[index + 1] ?? steps.length;
  const position = selected && cursor ? start + (end - start) * cursor.fraction : steps.length;
  const seek = (value: number) => {
    const i = positions.findLastIndex((point) => point <= value);
    const build = steps[i];
    const from = positions[i] ?? 0;
    const to = positions[i + 1] ?? steps.length;
    setCursor(build && value < steps.length ? { id: build.id, fraction: (value - from) / (to - from) } : null);
  };
  return <>
    {open && selected && (preview?.text ?
      <HistoricalPreview text={preview.text} screen={screen} /> :
      <div className="absolute inset-0 grid place-items-center bg-background" role="status">
        {preview?.id === selected.id ? "Build unavailable" : "Loading build…"}
      </div>)}
    <div id={props.id} className={`${styles.timeline} text-xs`} data-open={open}>
      <div className={styles.body} inert={!open} aria-hidden={!open}>
        <div className="flex items-center gap-3">
          <span className="mr-auto">{selected ? "Build " + (index + 1) + " · " + new Date(selected.at).toLocaleTimeString() : "Live"}</span>
          <button type="button" aria-pressed={highlights} disabled={index < 1}
            onClick={() => setHighlights(!highlights)}>Highlights</button>
          <button type="button" disabled={!selected} onClick={() => setCursor(null)}>Back to live</button>
        </div>
        {steps.length ? <>
          <div className={styles.ruler} ref={rulerRef}>
            <BuildTimeRuler times={steps.map((build) => build.at)} positions={positions}
              position={position} selectedIndex={index} width={rulerWidth} />
            <input className={styles.slider} type="range" aria-label="Scrub builds"
              min={0} max={steps.length} step="any" value={position}
              aria-valuetext={selected ? "Build " + (index + 1) : "Live"}
              onChange={(event) => seek(event.currentTarget.valueAsNumber)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const next = (index < 0 ? steps.length : index) + (event.key === "ArrowRight" ? 1 : -1);
                seek(positions[Math.max(0, next)] ?? steps.length);
              }} />

          </div>
          <small>{steps.length} completed {steps.length === 1 ? "build" : "builds"}</small>
        </> : <p>No completed builds for this file yet.</p>}
      </div>
    </div>
  </>;
}
