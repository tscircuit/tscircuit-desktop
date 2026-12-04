import { md5 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { filesystemEnvironment } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { readBuiltCircuitJson } from "./projectFsMap";

export type TimelineView = "pcb" | "schematic";
export type ViewFingerprints = Record<TimelineView, string | null>;

export interface TimelineBuild {
  id: string;
  at: number;
  scope?: string;
  text?: string;
  sourceHash?: string;
  fingerprints: ViewFingerprints;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fingerprintsFor(text: string): ViewFingerprints | null {
  try {
    const elements: unknown = JSON.parse(text);
    if (!Array.isArray(elements)) return null;
    const byView: Record<TimelineView, string[]> = { pcb: [], schematic: [] };
    for (const element of elements) {
      if (!isRecord(element) || typeof element.type !== "string") continue;
      const view = element.type.startsWith("pcb_")
        ? "pcb"
        : element.type.startsWith("schematic_")
          ? "schematic"
          : null;
      if (view === null) continue;
      let drawing = element;
      if (element.type === "schematic_group") {
        // The schematic renderer draws a group only when its boundary is visible.
        if (!element.show_boundary || element.show_as_schematic_box) continue;
        drawing = {
          type: element.type,
          center: element.center,
          width: element.width,
          height: element.height,
          name: element.name || undefined,
          schematic_length_unit: element.schematic_length_unit,
        };
      }
      byView[view].push(
        JSON.stringify(drawing, (_key, value: unknown) =>
          isRecord(value)
            ? Object.fromEntries(
                Object.entries(value)
                  .filter(
                    ([key]) =>
                      !key.endsWith("_id") &&
                      !key.endsWith("_ids") &&
                      // Connectivity keys identify hover targets, not wire geometry.
                      (view !== "schematic" || key !== "subcircuit_connectivity_map_key"),
                  )
                  .sort(([a], [b]) => a.localeCompare(b)),
              )
            : value,
        ),
      );
    }
    const hash = (elements: string[]) =>
      elements.length === 0
        ? null
        : bytesToHex(md5(new TextEncoder().encode(JSON.stringify(elements.sort()))));
    return { pcb: hash(byView.pcb), schematic: hash(byView.schematic) };
  } catch {
    return null;
  }
}

/** Keep the first visible build and each subsequent change, including a removal or revert. */
export function buildsForView(builds: readonly TimelineBuild[], view: TimelineView) {
  let previous: string | null = null;
  return builds.filter((build) => {
    const fingerprint = build.fingerprints[view];
    const changed = fingerprint !== previous;
    previous = fingerprint;
    return changed;
  });
}

export const useTimelineStore = create<{ builds: TimelineBuild[] }>(() => ({ builds: [] }));
let sequence = 0;
const MAX_CHARS = 16 * 1024 * 1024;

export function rememberBuild(
  scope: string,
  text: string,
  sourceHash?: string,
): TimelineBuild | null {
  let recorded: TimelineBuild | null = null;
  useTimelineStore.setState((state) => {
    const latest = state.builds.findLast((build) => build.scope === scope);
    if (latest?.text === text) {
      const repeated =
        sourceHash !== undefined && sourceHash !== latest.sourceHash
          ? { ...latest, sourceHash }
          : latest;
      recorded = repeated;
      if (repeated === latest) return state;
      return {
        builds: state.builds.map((build) => (build === latest ? repeated : build)),
      };
    }
    const fingerprints = fingerprintsFor(text);
    if (fingerprints === null) return state;
    recorded = {
      scope,
      text,
      fingerprints,
      ...(sourceHash === undefined ? {} : { sourceHash }),
      at: Date.now(),
      id: "preview:" + ++sequence,
    };
    const builds = [...state.builds, recorded];
    let size = 0;
    for (let i = builds.length - 1; i >= 0; i--) {
      size += builds[i]?.text?.length ?? 0;
      if (size > MAX_CHARS || builds.length - i > 512) return { builds: builds.slice(i + 1) };
    }
    return { builds };
  });
  return recorded;
}

interface DesktopHistory {
  environmentId: EnvironmentId;
  cwd: string;
  entryFile: string;
}

const HISTORY_DIR = ".tscircuit-build-history";
const HISTORY_OPTIONS = { refresh: true, reportDefect: false, reportFailure: false } as const;
const TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z)$/;

function readTimestamp(value: string) {
  return TIMESTAMP.test(value)
    ? Date.parse(value.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3"))
    : NaN;
}

function desktopHistoryPath(entryFile: string) {
  return `${HISTORY_DIR}/desktop/${entryFile}`;
}

async function listDesktopBuilds(
  { environmentId, cwd, entryFile }: DesktopHistory,
  signal?: AbortSignal,
) {
  const directoryPath = desktopHistoryPath(entryFile);
  const listing = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }),
    { ...HISTORY_OPTIONS, ...(signal ? { signal } : {}) },
  );
  if (listing._tag !== "Success") return [];
  return listing.value.entries.flatMap((entry) => {
    if (entry.kind !== "file" || !entry.path.endsWith(".circuit.json")) return [];
    const at = readTimestamp(entry.path.slice(directoryPath.length + 1, -".circuit.json".length));
    return Number.isFinite(at) ? [{ id: entry.path, at }] : [];
  });
}

const pendingSaves = new Map<string, Promise<void>>();

export function saveTimelineBuild(input: DesktopHistory & { build: TimelineBuild }): Promise<void> {
  const { environmentId, cwd, entryFile, build } = input;
  const key = JSON.stringify([environmentId, cwd, entryFile]);
  const save = (pendingSaves.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (build.text === undefined) return;
      const latest = (await listDesktopBuilds(input)).sort((a, b) => b.at - a.at)[0];
      if (latest) {
        const text = await readBuiltCircuitJson(
          environmentId,
          cwd,
          latest.id,
          new AbortController().signal,
        );
        if (text === build.text) return;
      }
      const at = Math.max(build.at, latest ? latest.at + 1 : build.at);
      const timestamp = new Date(at).toISOString().replaceAll(":", "-");
      const relativePath = `${desktopHistoryPath(entryFile)}/${timestamp}.circuit.json`;
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.writeFile,
        {
          environmentId,
          input: { cwd, relativePath, contents: build.text },
        },
        { reportFailure: false },
      );
      if (result._tag !== "Success")
        throw new Error("Could not save the build to project history.");
    })
    .finally(() => {
      if (pendingSaves.get(key) === save) pendingSaves.delete(key);
    });
  pendingSaves.set(key, save);
  return save;
}

async function listCliBuilds(input: {
  environmentId: EnvironmentId;
  cwd: string;
  outputPath: string | null;
  signal: AbortSignal;
}) {
  const { environmentId, cwd, outputPath, signal } = input;
  if (!outputPath) return [];
  const segments = outputPath.split("/");
  const dist = segments.indexOf("dist");
  if (dist < 0) return [];
  const directoryPath = [...segments.slice(0, dist), HISTORY_DIR].join("/");
  const opts = { ...HISTORY_OPTIONS, signal };
  const listing = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }),
    opts,
  );
  if (listing._tag !== "Success") return [];
  const builds = listing.value.entries.flatMap((entry) => {
    if (entry.kind !== "directory") return [];
    const at = readTimestamp(entry.path.slice(directoryPath.length + 1));
    return Number.isFinite(at)
      ? [{ id: entry.path + "/" + segments.slice(dist).join("/"), at }]
      : [];
  });
  const present: typeof builds = [];
  for (let i = 0; i < builds.length && !signal.aborted; i += 64) {
    const batch = builds.slice(i, i + 64);
    const paths = batch.map((build) => cwd.replace(/[\\/]+$/, "") + "/" + build.id);
    const meta = await executeAtomQuery(
      appAtomRegistry,
      filesystemEnvironment.getMetadata({ environmentId, input: { paths } }),
      opts,
    );
    if (meta._tag === "Success")
      present.push(...batch.filter((_, j) => meta.value.entries[j]?.kind === "file"));
  }
  return present;
}

export async function listArchivedBuilds(
  input: DesktopHistory & {
    outputPath: string | null;
    signal: AbortSignal;
    cached: Map<string, ViewFingerprints>;
  },
): Promise<TimelineBuild[]> {
  const { environmentId, cwd, signal, cached } = input;
  const [desktop, cli] = await Promise.all([
    listDesktopBuilds(input, signal),
    listCliBuilds(input),
  ]);
  const present = [...desktop, ...cli];
  const result: TimelineBuild[] = [];
  for (let i = 0; i < present.length && !signal.aborted; i += 8) {
    const batch = await Promise.all(
      present.slice(i, i + 8).map(async (build) => {
        const known = cached.get(build.id);
        if (known) return { ...build, fingerprints: known };
        const text = await readBuiltCircuitJson(environmentId, cwd, build.id, signal);
        const fingerprints = text === null ? null : fingerprintsFor(text);
        if (fingerprints === null || signal.aborted) return null;
        cached.set(build.id, fingerprints);
        return { ...build, fingerprints };
      }),
    );
    for (const build of batch) {
      if (build) result.push(build);
    }
  }
  return result.sort((a, b) => a.at - b.at);
}
