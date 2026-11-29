import type { ScopedThreadRef } from "@t3tools/contracts";
import { kiCadExtension } from "@t3tools/shared/kicad";

import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { focusedCircuitFile } from "./orderActions";

export function withFocusedKiCadFile(prompt: string, ref: ScopedThreadRef): string {
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
  const path = focusedCircuitFile(panel);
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
