import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { filesystemEnvironment } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";

export interface TimelineBuild {
  id: string;
  at: number;
  scope?: string;
  text?: string;
  sourceHash?: string;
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
      return {
        builds: state.builds.map((build) => (build === latest ? { ...build, sourceHash } : build)),
      };
    }
    const builds = [
      ...state.builds,
      {
        scope,
        text,
        ...(sourceHash === undefined ? {} : { sourceHash }),
        at: Date.now(),
        id: "preview:" + ++sequence,
      },
    ];
    let size = 0;
    for (let i = builds.length - 1; i >= 0; i--) {
      size += builds[i]?.text?.length ?? 0;
      if (size > MAX_CHARS || builds.length - i > 512) return { builds: builds.slice(i + 1) };
    }
    return { builds };
  });
}

export async function listArchivedBuilds(input: {
  environmentId: EnvironmentId;
  cwd: string;
  outputPath: string;
  signal: AbortSignal;
}): Promise<TimelineBuild[]> {
  const { environmentId, cwd, outputPath, signal } = input;
  const segments = outputPath.split("/");
  const dist = segments.indexOf("dist");
  if (dist < 0) return [];
  const directoryPath = [...segments.slice(0, dist), ".tscircuit-build-history"].join("/");
  const opts = { signal, refresh: true, reportDefect: false, reportFailure: false } as const;
  const listing = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }),
    opts,
  );
  if (listing._tag !== "Success") return [];
  const builds = listing.value.entries.flatMap((entry) => {
    const timestamp = entry.path.slice(directoryPath.length + 1);
    if (entry.kind !== "directory" || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z$/.test(timestamp))
      return [];
    const at = Date.parse(timestamp.replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3"));
    return Number.isFinite(at)
      ? [{ id: entry.path + "/" + segments.slice(dist).join("/"), at }]
      : [];
  });
  const result: TimelineBuild[] = [];
  for (let i = 0; i < builds.length; i += 64) {
    const batch = builds.slice(i, i + 64);
    const paths = batch.map((b) => cwd.replace(/[\\/]+$/, "") + "/" + b.id);
    const meta = await executeAtomQuery(
      appAtomRegistry,
      filesystemEnvironment.getMetadata({ environmentId, input: { paths } }),
      opts,
    );
    if (meta._tag === "Success")
      result.push(...batch.filter((_, j) => meta.value.entries[j]?.kind === "file"));
  }
  return result.sort((a, b) => a.at - b.at);
}
