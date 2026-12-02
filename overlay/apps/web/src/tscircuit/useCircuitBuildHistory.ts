import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { circuitBuildOutput } from "./builtCircuit";
import { loadCircuitBuildHistory } from "./circuitBuildHistory";
import { type SavedCircuitBuild, isDrawableCircuitBuild } from "./savedCircuitBuild";
import { readBuiltCircuitJson } from "./projectFsMap";

const HISTORY_REFRESH_INTERVAL_MS = 3_000;

export function useCircuitBuildHistory(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly output: ReturnType<typeof circuitBuildOutput>;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const { environmentId, cwd, visible, workspaceMutationId } = input;
  const projectDir = input.output?.projectDir ?? null;
  const path = input.output?.path ?? null;
  const scope = JSON.stringify([environmentId, cwd, projectDir, path]);
  const [found, setFound] = useState<{
    scope: string;
    revision: string | null;
    steps: ReadonlyArray<SavedCircuitBuild>;
    failed: boolean;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes persisted build metadata while visible, including builds created outside the app
  useEffect(() => {
    if (!visible || !cwd || projectDir === null || path === null) return;
    const abort = new AbortController();
    let loading = false;
    const load = () => {
      if (loading) return;
      loading = true;
      loadCircuitBuildHistory(environmentId, cwd, { projectDir, path }, abort.signal)
        .then((steps) => {
          if (!abort.signal.aborted)
            setFound({ scope, revision: workspaceMutationId, steps, failed: false });
        })
        .catch(() => {
          if (!abort.signal.aborted)
            setFound((previous) => ({
              scope,
              revision: workspaceMutationId,
              steps: previous?.scope === scope ? previous.steps : [],
              failed: true,
            }));
        })
        .finally(() => {
          loading = false;
        });
    };
    load();
    window.addEventListener("focus", load);
    const interval = window.setInterval(load, HISTORY_REFRESH_INTERVAL_MS);
    return () => {
      abort.abort();
      window.removeEventListener("focus", load);
      window.clearInterval(interval);
    };
  }, [environmentId, cwd, projectDir, path, scope, visible, workspaceMutationId]);
  return {
    steps: found?.scope === scope ? found.steps : [],
    failed: found?.scope === scope && found.revision === workspaceMutationId && found.failed,
  };
}

// Each cached build can keep two sandboxed viewers alive in split mode.
const MAX_RETAINED_BUILDS = 3;

interface LoadedSnapshot {
  readonly revision: number;
  readonly path: string;
  readonly text: string;
}

export function useSavedCircuitBuild(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly build: SavedCircuitBuild | undefined;
  readonly scope: string | null;
  readonly selection: object | null;
}) {
  const { environmentId, cwd, build, scope, selection } = input;
  const path = build?.path ?? null;
  const immutable = build?.at != null;
  const cacheScope = JSON.stringify([environmentId, cwd, scope]);
  const [found, setFound] = useState<{
    scope: string;
    revision: number;
    selection: object | null;
    path: string;
    snapshot: LoadedSnapshot | null;
    retained: ReadonlyArray<LoadedSnapshot>;
  } | null>(null);
  const local = found?.scope === cacheScope ? found : null;
  const cached = immutable ? local?.retained.find((snapshot) => snapshot.path === path) : undefined;
  const current = local !== null && local.selection === selection && local.path === path;
  if (local !== null && cached !== undefined && !current) {
    setFound({
      ...local,
      path: cached.path,
      selection,
      snapshot: cached,
      retained: [cached, ...local.retained.filter((item) => item !== cached)],
    });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads an archive; selection changes cancel stale reads
  useEffect(() => {
    if (!cwd || path === null || cached !== undefined) return;
    const abort = new AbortController();
    const store = (text: string | null) => {
      if (abort.signal.aborted) return;
      setFound((previous) => {
        const revision = (previous?.revision ?? 0) + 1;
        const snapshot = text === null ? null : { revision, path, text };
        const retained = previous?.scope === cacheScope ? previous.retained : [];
        return {
          scope: cacheScope,
          revision,
          path,
          selection,
          snapshot,
          retained:
            snapshot === null || !immutable
              ? retained
              : [snapshot, ...retained].slice(0, MAX_RETAINED_BUILDS),
        };
      });
    };
    readBuiltCircuitJson(environmentId, cwd, path, abort.signal)
      .then((text) => store(text !== null && isDrawableCircuitBuild(text) ? text : null))
      .catch(() => store(null));
    return () => abort.abort();
  }, [environmentId, cwd, path, cacheScope, selection, immutable, cached]);
  const loading = path !== null && !current && cached === undefined;
  const displayed = cached ?? (current || loading ? local?.snapshot : null) ?? null;
  const retained = local?.retained ?? [];
  return {
    loading,
    displayed,
    retained:
      displayed !== null && !retained.includes(displayed) ? [...retained, displayed] : retained,
  };
}
