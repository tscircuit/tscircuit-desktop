import { altiumExtension } from "@t3tools/shared/altium";
import type { EnvironmentId, ProjectEntry, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState } from "react";

import { useProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import { useRightPanelStore } from "~/rightPanelStore";
import type { AltiumDocumentLink } from "./convertAltium";
import { useNativeDesignPreview } from "./useNativeDesignPreview";

type Layout = "pcb" | "schematic";

export interface DesignCompanion {
  readonly screen: Layout;
  readonly path: string | null;
  readonly open: () => void;
}

/** Match the actual filename in this directory, including its case on disk. */
function findDesignCompanion(
  entries: readonly Pick<ProjectEntry, "path" | "kind">[],
  path: string,
  screen: Layout,
  rootSchematic: string | null,
  returnBoard: string | null,
): string | null {
  const prefix = path.slice(0, path.lastIndexOf("/") + 1);
  const extension = altiumExtension(path)
    ? screen === "pcb"
      ? ".pcbdoc"
      : ".schdoc"
    : screen === "pcb"
      ? ".kicad_pcb"
      : ".kicad_sch";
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

function nearbyAltiumProject(entries: readonly ProjectEntry[], document: string): string | null {
  const projects = entries.filter(
    ({ kind, path }) => kind === "file" && altiumExtension(path) === "prjpcb",
  );
  const sameStem = document.slice(0, document.lastIndexOf(".")).toLowerCase() + ".prjpcb";
  return (
    projects.find(({ path }) => path.toLowerCase() === sameStem)?.path ??
    (projects.length === 1 ? projects[0]!.path : null)
  );
}

function projectCompanion(
  project: string,
  documents: readonly AltiumDocumentLink[],
  active: string,
  screen: Layout,
  preferred: string | null,
  sibling: string | null,
): string | null {
  const paths = documents.flatMap(({ path }) => (path === null ? [] : [path]));
  if (!paths.some((path) => path.toLowerCase() === active.toLowerCase())) return sibling;
  const extension = screen === "pcb" ? "pcbdoc" : "schdoc";
  const options = paths.filter((path) => altiumExtension(path) === extension);
  const match = options.find((path) => path.toLowerCase() === preferred?.toLowerCase());
  // A project with several candidates lets the user choose the sheet or board.
  return match ?? (options.length > 1 ? project : (options[0] ?? null));
}

export interface DesignCompanionInput {
  readonly altiumProject: string | null;
  readonly relativePath: string;
  readonly screen: Layout;
  readonly rootSchematic: string | null;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}

export function useDesignCompanion(input: DesignCompanionInput): DesignCompanion {
  const { relativePath, screen, environmentId, cwd, workspaceMutationId, visible } = input;
  const directory = relativePath.slice(0, Math.max(0, relativePath.lastIndexOf("/")));
  const listing = useProjectEntriesQuery(environmentId, cwd, directory, workspaceMutationId);
  const refresh = useEffectEvent(listing.refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rechecks the directory when a native design is saved or a companion is created outside Desktop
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
  const entries = listing.data?.entries ?? [];
  const returnBoard =
    screen === "pcb" && lastPair?.schematic === relativePath ? lastPair.pcb : null;
  const sibling = findDesignCompanion(
    entries,
    relativePath,
    screen,
    input.rootSchematic,
    returnBoard,
  );
  const project = altiumExtension(relativePath)
    ? (input.altiumProject ?? nearbyAltiumProject(entries, relativePath))
    : null;
  const manifest = useNativeDesignPreview({
    ...input,
    relativePath: project ?? "",
    visible: visible && project !== null,
  });
  const path =
    project && manifest?.documents
      ? projectCompanion(
          project,
          manifest.documents,
          relativePath,
          screen,
          returnBoard ?? sibling,
          sibling,
        )
      : sibling;
  return {
    path,
    screen,
    open: () => {
      if (!path) return;
      if (
        screen === "schematic" &&
        path !== project &&
        /\.(?:kicad_pcb|pcbdoc)$/i.test(relativePath)
      ) {
        setLastPair({ pcb: relativePath, schematic: path });
      }
      useRightPanelStore.getState().openFile(input.threadRef, path);
    },
  };
}
