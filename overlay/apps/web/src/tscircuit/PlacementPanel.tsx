import { m } from "~/i18n/messages";
import { msg, useMessages } from "gt-react";
import {
  CircuitJson3dPlacementViewer,
  type PlacementDraft,
} from "@tscircuit/3d-viewer-placement-editor";
import "@tscircuit/3d-viewer-placement-editor/styles.css";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";

import { appendToPrompt } from "./circuitViews";
import type { PlacementSurface } from "./placementSurface";
import { PlacementToolbar, type PlacementControls, type PlacementMode } from "./PlacementToolbar";
import "./placementPanel.css";

const waitingForViewer: PlacementControls = {
  ready: false,
  mode: "move",
  canUndo: false,
  canRedo: false,
  hasSelection: false,
};

function editorControl<T extends HTMLElement = HTMLButtonElement>(viewer: ParentNode, id: string) {
  return viewer.querySelector<T>(`[data-placement-control="${id}"]`);
}

function viewerCanvas(viewer: ParentNode) {
  return viewer.querySelector<HTMLCanvasElement>(
    'canvas[aria-label="Interactive PCB placement viewport"]',
  );
}

function setOrbitView(viewer: HTMLElement) {
  const select = editorControl<HTMLSelectElement>(viewer, "view");
  if (!select || select.value === "Perspective") return;
  const focused = document.activeElement;
  select.value = "Perspective";
  select.dispatchEvent(new Event("change"));
  const current = document.activeElement;
  if (focused !== current && current instanceof HTMLElement && viewer.contains(current)) {
    if (focused instanceof HTMLElement && focused !== document.body) {
      focused.focus({ preventScroll: true });
    } else {
      current.blur();
    }
  }
}

function containPlacementDialogs(host: HTMLElement) {
  // The pinned editor calls showModal() even when embedded. Open the same
  // dialog in the pane so the rest of Desktop can still receive input.
  let openingInPane = false;
  const openDialogInPane = (event: ToggleEvent) => {
    const dialog = event.target;
    if (
      openingInPane ||
      event.newState !== "open" ||
      !(dialog instanceof HTMLDialogElement) ||
      dialog.dataset.placementControl !== "modal"
    )
      return;
    event.preventDefault();
    dialog.closedBy = "any";
    openingInPane = true;
    try {
      dialog.show();
    } finally {
      openingInPane = false;
    }
  };
  host.addEventListener("beforetoggle", openDialogInPane, true);
  return () => host.removeEventListener("beforetoggle", openDialogInPane, true);
}

function readControls(editor: HTMLElement): PlacementControls {
  const mode = editor.querySelector<HTMLButtonElement>('.design-toolset [aria-pressed="true"]')
    ?.dataset.mode as PlacementMode | undefined;
  return {
    ready: true,
    mode: mode ?? "select",
    canUndo: editorControl(editor, "undo")?.disabled === false,
    canRedo: editorControl(editor, "redo")?.disabled === false,
    hasSelection: editorControl(editor, "precision")?.hidden === false,
  };
}

function componentNamedPrompt(draft: PlacementDraft) {
  const unnamed = new Set(
    draft.changes
      .filter((change) => change.reference === change.pcbComponentId)
      .map((change) => change.reference),
  );

  // Match the placement editor 0.0.2 prompt format at the Desktop boundary.
  return draft.prompt
    .replace(/^([^\n]+)\n {2}Circuit JSON IDs [^\n]+\n/gm, (_, heading: string) => {
      const partNumber = heading.indexOf(" (");
      const name = partNumber === -1 ? heading : heading.slice(0, partNumber);
      return unnamed.has(name) ? m(msg("Unnamed component\n")) : `${heading}\n`;
    })
    .replace(
      /^Stage the following mechanical changes on [^\n]+ in board-space millimetres\.$/m,
      "Stage the following mechanical changes on the PCB in board-space millimetres.",
    )
    .replace(/^(MH\d+) \([^\n]+\)(?=: set the plated mounting hole center)/gim, "$1");
}

export default function PlacementPanel({
  surface,
  composerDraftTarget,
}: {
  readonly surface: PlacementSurface;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const resolveMessage = useMessages();
  const viewer = useRef<HTMLDivElement>(null);
  const [controls, setControls] = useState(waitingForViewer);
  const [draft, setDraft] = useState<PlacementDraft | null>(null);
  const { circuitJson, relativePath, canUsePrompt } = surface;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror the pinned editor's imperative controls
  useEffect(() => {
    const host = viewer.current;
    if (!host) return;

    const restoreDialogs = containPlacementDialogs(host);

    const sync = (setDefaultView: boolean) => {
      const editor = host.querySelector<HTMLElement>(".placement-viewer-host[data-ready]");
      if (editor && setDefaultView) setOrbitView(host);
      const next = editor ? readControls(editor) : waitingForViewer;
      setControls((current) =>
        current.ready === next.ready &&
        current.mode === next.mode &&
        current.canUndo === next.canUndo &&
        current.canRedo === next.canRedo &&
        current.hasSelection === next.hasSelection
          ? current
          : next,
      );
    };

    const observer = new MutationObserver((mutations) =>
      sync(mutations.some((mutation) => mutation.attributeName === "data-ready")),
    );
    observer.observe(host, {
      subtree: true,
      attributeFilter: ["data-ready", "disabled", "aria-pressed", "hidden"],
    });
    sync(true);
    return () => {
      observer.disconnect();
      restoreDialogs();
    };
  }, []);

  const runTool = (id: string) => {
    const host = viewer.current;
    if (!host) return;
    const canvas = viewerCanvas(host);
    canvas?.focus({ preventScroll: true });
    if (id === "select") {
      canvas?.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
      return;
    }
    const control =
      id === "pivot"
        ? host.querySelector<HTMLButtonElement>('[data-tool-setting="pivot"]')
        : editorControl(host, id);
    control?.click();
    if (id === "design-reset") setOrbitView(host);
  };

  const sendPrompt = async () => {
    if (!draft?.prompt) return;
    const prompt = componentNamedPrompt(draft);
    if (canUsePrompt) {
      const store = useComposerDraftStore.getState();
      const existing = store.getComposerDraft(composerDraftTarget)?.prompt ?? "";
      store.setPrompt(composerDraftTarget, appendToPrompt(existing, prompt));
      return;
    }

    try {
      await navigator.clipboard.writeText(prompt);
      toastManager.add({ type: "success", title: resolveMessage(msg("Placement prompt copied")) });
    } catch {
      toastManager.add({
        type: "error",
        title: resolveMessage(msg("Could not copy the placement prompt")),
      });
    }
  };

  return (
    <div
      role="application"
      aria-label={resolveMessage(msg("PCB placement editor"))}
      className="flex min-h-0 flex-1 flex-col"
    >
      <PlacementToolbar
        controls={controls}
        canSend={controls.ready && Boolean(draft?.prompt)}
        copyOnly={!canUsePrompt}
        runTool={runTool}
        sendPrompt={() => void sendPrompt()}
      />
      <div className="relative min-h-0 flex-1">
        <div ref={viewer} data-desktop-placement-viewer className="absolute inset-0">
          <CircuitJson3dPlacementViewer
            circuitJson={circuitJson}
            sourcePath={relativePath}
            onDraftChange={setDraft}
          />
        </div>
      </div>
    </div>
  );
}
