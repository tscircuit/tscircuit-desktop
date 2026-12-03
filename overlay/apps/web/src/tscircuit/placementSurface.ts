import type { CircuitJson3dPlacementViewerProps } from "@tscircuit/3d-viewer-placement-editor";

import { isRecord } from "./orderRequest";
import type { CompletedViewerRun } from "./runframeMessages";
import { readViewerCircuit } from "./readViewerCircuit";

type PlacementCircuit = CircuitJson3dPlacementViewerProps["circuitJson"];

export interface PlacementSurface {
  readonly id: `placement:${string}`;
  readonly kind: "placement";
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly circuitJson: PlacementCircuit;
  readonly canUsePrompt: boolean;
}

export const placementSurfaceId = (workspaceRoot: string, path: string): PlacementSurface["id"] =>
  `placement:${encodeURIComponent(workspaceRoot)}:${encodeURIComponent(path)}`;

function readCircuit(value: unknown): PlacementCircuit {
  const isElement = (element: unknown): element is PlacementCircuit[number] =>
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

export async function loadPlacementCircuit(
  source: string | CompletedViewerRun,
  viewer: Window | null | undefined,
  targetOrigin: string,
  signal: AbortSignal,
): Promise<PlacementCircuit> {
  if (typeof source === "string") {
    const parsed: unknown = JSON.parse(source);
    return readCircuit(parsed);
  }
  if (!viewer) throw new Error("The circuit viewer is currently unavailable.");

  return readCircuit(await readViewerCircuit(viewer, targetOrigin, signal));
}
