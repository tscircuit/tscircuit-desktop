import type { ScopedThreadRef } from "@t3tools/contracts";
import { altiumExtension } from "@t3tools/shared/altium";
import { kiCadExtension } from "@t3tools/shared/kicad";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { focusedCircuitFile } from "./orderActions";

export function withFocusedNativeDesignFile(prompt: string, ref: ScopedThreadRef): string {
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  const path = focusedCircuitFile(panel);
  if (path && altiumExtension(path)) {
    return [
      prompt,
      `Open Altium file in the workspace: ${JSON.stringify(path)}. Inspect the native document. Apply requested changes directly to text-format files, preserving their encoding. Compound-binary documents support viewing only; request an ASCII copy for edits. Desktop converts the saved document to Circuit JSON for viewing.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  const extension = path && kiCadExtension(path);
  if (!extension) return prompt;
  const target =
    extension === "kicad_pro"
      ? "Edit the native project or its companion board or schematic as appropriate."
      : "Apply requested design changes directly to this native KiCad file.";
  return [
    prompt,
    `Open KiCad file in the workspace: ${JSON.stringify(path)}. ${target} Desktop generates the Circuit JSON preview in memory.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
