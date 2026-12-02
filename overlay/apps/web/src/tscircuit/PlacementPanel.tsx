import {
  CircuitJson3dPlacementViewer,
  type PlacementDraft,
} from "@tscircuit/3d-viewer-placement-editor";
import "@tscircuit/3d-viewer-placement-editor/styles.css";

import { toastManager } from "~/components/ui/toast";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";

import { appendToPrompt } from "./circuitViews";
import type { PlacementSurface } from "./placementSurface";

export default function PlacementPanel({
  surface,
  composerDraftTarget,
}: {
  readonly surface: PlacementSurface;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const addToPrompt = ({ prompt }: PlacementDraft) => {
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(composerDraftTarget)?.prompt ?? "";
    store.setPrompt(composerDraftTarget, appendToPrompt(existing, prompt));
    toastManager.add({ type: "success", title: "Added to your prompt" });
  };

  return (
    <div role="application" aria-label="PCB placement editor" className="relative min-h-0 flex-1">
      <div className="absolute inset-0">
        <CircuitJson3dPlacementViewer
          circuitJson={surface.circuitJson}
          sourcePath={surface.relativePath}
          {...(surface.canUsePrompt ? { onUsePrompt: addToPrompt } : {})}
        />
      </div>
    </div>
  );
}
