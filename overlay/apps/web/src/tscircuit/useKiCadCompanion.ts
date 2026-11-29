import type { EnvironmentId, ProjectEntry, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState } from "react";

import { useProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import { useRightPanelStore } from "~/rightPanelStore";

type Layout = "pcb" | "schematic";

export interface KiCadCompanion {
  readonly screen: Layout;
  readonly path: string | null;
  readonly open: () => void;
}

/** Match the actual filename in this directory, including its case on disk. */
function findKiCadCompanion(
  entries: readonly Pick<ProjectEntry, "path" | "kind">[],
  path: string,
  screen: Layout,
  rootSchematic: string | null,
  returnBoard: string | null,
): string | null {
  const prefix = path.slice(0, path.lastIndexOf("/") + 1);
  const extension = screen === "pcb" ? ".kicad_pcb" : ".kicad_sch";
  const sameStem = path.slice(0, path.lastIndexOf(".")) + extension;
  const files = entries.filter((entry) => entry.kind === "file").map((entry) => entry.path);
  // Only a root sheet named by the board can override a missing same-name schematic.
  const root = rootSchematic && !/[\\/]/.test(rootSchematic) ? prefix + rootSchematic : null;
  for (const name of [returnBoard, sameStem, root]) {
    if (!name || !name.toLowerCase().endsWith(extension)) continue;
    if (files.includes(name)) return name;
    const matches = files.filter((file) => file.toLowerCase() === name.toLowerCase());
    if (matches.length === 1) return matches[0] ?? null;
  }
  return null;
}

export interface KiCadCompanionInput {
  readonly relativePath: string;
  readonly screen: Layout;
  readonly rootSchematic: string | null;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}

export function useKiCadCompanion(input: KiCadCompanionInput): KiCadCompanion {
  const { relativePath, screen, environmentId, cwd, workspaceMutationId, visible } = input;
  const directory = relativePath.slice(0, Math.max(0, relativePath.lastIndexOf("/")));
  const listing = useProjectEntriesQuery(environmentId, cwd, directory, workspaceMutationId);
  const refresh = useEffectEvent(listing.refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rechecks available companion files when the user returns from KiCad or creates one outside Desktop
  useEffect(() => {
    if (!visible) return;
    const check = () => refresh();
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 3_000);
    return () => {
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [visible]);
  const [lastPair, setLastPair] = useState<{ pcb: string; schematic: string } | null>(null);
  const path = findKiCadCompanion(
    listing.data?.entries ?? [],
    relativePath,
    screen,
    input.rootSchematic,
    screen === "pcb" && lastPair?.schematic === relativePath ? lastPair.pcb : null,
  );
  return {
    path,
    screen,
    open: () => {
      if (!path) return;
      if (screen === "schematic" && relativePath.toLowerCase().endsWith(".kicad_pcb")) {
        setLastPair({ pcb: relativePath, schematic: path });
      }
      useRightPanelStore.getState().openFile(input.threadRef, path);
    },
  };
}
