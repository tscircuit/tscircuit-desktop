import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { orderSurface, circuithubSurface, circuithubEstimateSurface } from "./orderSurface";

/** The panel with the Order tab ordering `relativePath`, or leaving the choice open again. */
export const withOrderFile = (
  panel: ThreadRightPanelState,
  relativePath: string | undefined,
  kind: "order" | "circuithub" | "circuithub-estimate" = "order",
): ThreadRightPanelState => ({
  ...panel,
  surfaces: panel.surfaces.map((surface) =>
    surface.kind === kind
      ? kind === "order"
        ? orderSurface(relativePath)
        : kind === "circuithub"
          ? circuithubSurface(relativePath)
          : circuithubEstimateSurface(relativePath)
      : surface,
  ),
});

/** The file of the circuit on screen: null without one, undefined for the project's entry file. */
export function focusedCircuitFile(panel: ThreadRightPanelState): string | undefined | null {
  if (!panel.isOpen) return null;
  const active = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
  return active?.kind === "circuit" ? active.relativePath : null;
}

export function setOrderFile(
  ref: ScopedThreadRef,
  relativePath: string | undefined,
  kind: "order" | "circuithub" | "circuithub-estimate" = "order",
): void {
  const key = scopedThreadKey(rightPanelHostRef(ref));
  useRightPanelStore.setState((state) => {
    const panel = state.byThreadKey[key];
    return panel === undefined
      ? state
      : { byThreadKey: { ...state.byThreadKey, [key]: withOrderFile(panel, relativePath, kind) } };
  });
}

/**
 * Opens the Order tab, from its button, `/order` or the command palette. A
 * circuit on screen is the one to order. Without one the tab keeps the file it
 * had, and asks which circuit when it has none to go by.
 */
export function openOrderPane(ref: ScopedThreadRef): void {
  const store = useRightPanelStore.getState();
  const focused = focusedCircuitFile(
    selectThreadRightPanelState(store.byThreadKey, rightPanelHostRef(ref)),
  );
  store.open(ref, "order");
  if (focused !== null) setOrderFile(ref, focused);
}

export function openCircuithubPane(ref: ScopedThreadRef, relativePath: string): void {
  useRightPanelStore.getState().open(ref, "circuithub");
  setOrderFile(ref, relativePath, "circuithub");
}

export function openCircuithubEstimatePane(ref: ScopedThreadRef, relativePath: string): void {
  useRightPanelStore.getState().open(ref, "circuithub-estimate");
  setOrderFile(ref, relativePath, "circuithub-estimate");
}
