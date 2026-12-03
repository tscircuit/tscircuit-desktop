import { md5 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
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
      const view = element.type.startsWith("pcb_") ? "pcb" :
        element.type.startsWith("schematic_") ? "schematic" : null;
      if (view === null) continue;
      byView[view].push(JSON.stringify(element, (_key, value: unknown) =>
        isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value));
    }
    const hash = (elements: string[]) => elements.length === 0 ? null :
      bytesToHex(md5(new TextEncoder().encode(JSON.stringify(elements.sort()))));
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

export function rememberBuild(scope: string, text: string, sourceHash?: string) {
  if (text.length > MAX_CHARS) return;
  useTimelineStore.setState((state) => {
    const latest = state.builds.findLast((build) => build.scope === scope);
    if (sourceHash !== undefined && latest?.sourceHash === sourceHash) return state;
    if (latest?.text === text) {
      if (sourceHash === undefined) return state;
      return { builds: state.builds.map((build) => build === latest ? { ...build, sourceHash } : build) };
    }
    const fingerprints = fingerprintsFor(text);
    if (fingerprints === null) return state;
    const builds = [...state.builds, { scope, text, fingerprints, ...(sourceHash === undefined ? {} : { sourceHash }), at: Date.now(), id: "preview:" + ++sequence }];
    let size = 0;
    for (let i = builds.length - 1; i >= 0; i--) {
      size += builds[i]?.text?.length ?? 0;
      if (size > MAX_CHARS || builds.length - i > 512) return { builds: builds.slice(i + 1) };
    }
    return { builds };
  });
}

export async function listArchivedBuilds(input: {
  environmentId: EnvironmentId; cwd: string; outputPath: string; signal: AbortSignal; cached: Map<string, ViewFingerprints>;
}): Promise<TimelineBuild[]> {
  const { environmentId, cwd, outputPath, signal, cached } = input;
  const segments = outputPath.split("/");
  const dist = segments.indexOf("dist");
  if (dist < 0) return [];
  const directoryPath = [...segments.slice(0, dist), ".tscircuit-build-history"].join("/");
  const opts = { signal, refresh: true, reportDefect: false, reportFailure: false } as const;
  const listing = await executeAtomQuery(appAtomRegistry,
    projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }), opts);
  if (listing._tag !== "Success") return [];
  const builds = listing.value.entries.flatMap((entry) => {
    const timestamp = entry.path.slice(directoryPath.length + 1);
    if (entry.kind !== "directory" || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z$/.test(timestamp)) return [];
    const at = Date.parse(timestamp.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3"));
    return Number.isFinite(at) ? [{ id: entry.path + "/" + segments.slice(dist).join("/"), at }] : [];
  });
  const present: typeof builds = [];
  for (let i = 0; i < builds.length; i += 64) {
    const batch = builds.slice(i, i + 64);
    const paths = batch.map((b) => cwd.replace(/[\\/]+$/, "") + "/" + b.id);
    const meta = await executeAtomQuery(appAtomRegistry,
      filesystemEnvironment.getMetadata({ environmentId, input: { paths } }), opts);
    if (meta._tag === "Success") present.push(...batch.filter((_, j) => meta.value.entries[j]?.kind === "file"));
  }
  const result: TimelineBuild[] = [];
  for (let i = 0; i < present.length && !signal.aborted; i += 8) {
    const batch = await Promise.all(present.slice(i, i + 8).map(async (build) => {
      const known = cached.get(build.id);
      if (known) return { ...build, fingerprints: known };
      const text = await readBuiltCircuitJson(environmentId, cwd, build.id, signal);
      const fingerprints = text === null ? null : fingerprintsFor(text);
      if (fingerprints === null || signal.aborted) return null;
      cached.set(build.id, fingerprints);
      return { ...build, fingerprints };
    }));
    for (const build of batch) {
      if (build) result.push(build);
    }
  }
  return result.sort((a, b) => a.at - b.at);
}
