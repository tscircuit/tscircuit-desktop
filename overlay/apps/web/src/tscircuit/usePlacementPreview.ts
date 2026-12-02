import type { CircuitJson3dPlacementViewerProps } from "@tscircuit/3d-viewer-placement-editor";
import { type RefObject, useEffect, useState } from "react";

import { isRecord } from "./orderRequest";
import type { CompletedViewerRun } from "./runframeMessages";
import { requestViewerFrame } from "./viewerRequest";

type CircuitData = CircuitJson3dPlacementViewerProps["circuitJson"];
type Editor = typeof import("@tscircuit/3d-viewer-placement-editor").CircuitJson3dPlacementViewer;

type PlacementSource = string | CompletedViewerRun;
type PlacementAnswer =
  | {
      readonly status: "ready";
      readonly Editor: Editor;
      readonly circuit: CircuitData;
    }
  | { readonly status: "failed"; readonly message: string };
type PlacementSnapshot = {
  readonly file: string;
  readonly source: PlacementSource;
  readonly answer: PlacementAnswer;
};

function readCircuit(value: unknown): CircuitData {
  const isElement = (element: unknown): element is CircuitData[number] =>
    isRecord(element) && typeof element.type === "string";
  if (!Array.isArray(value) || !value.every(isElement)) {
    throw new Error("The preview did not return Circuit JSON.");
  }
  if (
    value.some((element) => element.type === "pcb_panel") ||
    value.filter((element) => element.type === "pcb_board").length !== 1
  ) {
    throw new Error("Placement needs one standalone PCB.");
  }
  return value;
}

async function loadCircuit(
  source: PlacementSource,
  viewer: Window | null | undefined,
  targetOrigin: string,
  signal: AbortSignal,
): Promise<CircuitData> {
  if (typeof source === "string") {
    const parsed: unknown = JSON.parse(source);
    return readCircuit(parsed);
  }
  if (!viewer) throw new Error("The circuit viewer is currently unavailable.");

  const response = await requestViewerFrame({
    viewer,
    targetOrigin,
    timeoutMs: 10_000,
    signal,
    message: (requestId) => ({ tscircuit_desktop_type: "get_circuit_json", request_id: requestId }),
    parse: (data, requestId) =>
      isRecord(data) &&
      data.tscircuit_desktop_type === "circuit_json" &&
      data.request_id === requestId
        ? data
        : null,
  });
  if (response.ok !== true) {
    throw new Error(
      typeof response.error_message === "string"
        ? response.error_message
        : "The circuit viewer could not read this board.",
    );
  }
  return readCircuit(response.circuit_json);
}

/** Keep the editor and its draft attached to the exact source revision that was opened. */
export function usePlacementPreview(input: {
  readonly active: boolean;
  readonly file: string | null;
  readonly source: PlacementSource | null;
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  readonly targetOrigin: string;
}) {
  const { active, file, source, frameRef, targetOrigin } = input;
  const [snapshot, setSnapshot] = useState<PlacementSnapshot | null>(null);
  const current = snapshot?.file === file && snapshot.source === source ? snapshot.answer : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the editor and requests Circuit JSON from the preview frame
  useEffect(() => {
    if (!active || file === null || source === null || current !== null) return;
    const abort = new AbortController();
    void Promise.all([
      import("@tscircuit/3d-viewer-placement-editor"),
      loadCircuit(source, frameRef.current?.contentWindow, targetOrigin, abort.signal),
      import("@tscircuit/3d-viewer-placement-editor/styles.css"),
    ]).then(
      ([module, circuit]) => {
        if (abort.signal.aborted) return;
        setSnapshot({
          file,
          source,
          answer: { status: "ready", Editor: module.CircuitJson3dPlacementViewer, circuit },
        });
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        const message =
          error instanceof Error ? error.message : "The placement editor could not open.";
        setSnapshot({ file, source, answer: { status: "failed", message } });
      },
    );
    return () => abort.abort();
  }, [active, current, file, source, frameRef, targetOrigin]);

  return { answer: current, retry: () => setSnapshot(null) };
}
