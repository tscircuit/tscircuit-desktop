import type { BatchSnapshot, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestBatchSnapshot } from "./batchRpc";

/** How often the tab asks while builds or agents are at work, and while nothing is. */
const BUSY_REFRESH_MS = 1_000;
const IDLE_REFRESH_MS = 5_000;

export type BatchSnapshotState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly snapshot: BatchSnapshot }
  | { readonly status: "failed" };

const isBusy = (snapshot: BatchSnapshot) =>
  snapshot.builds.running + snapshot.builds.queued > 0 ||
  snapshot.agents.working + snapshot.agents.queued > 0;

/**
 * The project's devices, kept current while the tab is visible. The server answers "unchanged"
 * when nothing moved, so asking often costs little. `refresh` asks at once, looking at the
 * project's files again, for after a command.
 */
export function useBatchSnapshot(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly visible: boolean;
  /** Changes when an agent's turn has edited the project. */
  readonly workspaceMutationId: string | null;
}): { readonly state: BatchSnapshotState; readonly refresh: () => void } {
  const { environmentId, cwd, visible, workspaceMutationId } = input;
  const [state, setState] = useState<BatchSnapshotState>({ status: "loading" });
  const [refreshes, setRefreshes] = useState(0);
  const latest = useRef<BatchSnapshot | null>(null);

  const accept = useEffectEvent((snapshot: BatchSnapshot) => {
    latest.current = snapshot;
    setState({ status: "ready", snapshot });
  });
  const fail = useEffectEvent(() => {
    // A failed refresh keeps the last good list on screen.
    setState((current) => (current.status === "ready" ? current : { status: "failed" }));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the environment for the project's devices while the tab is visible; faster while builds or agents run
  useEffect(() => {
    if (!cwd || !visible) return;
    const abort = new AbortController();
    let timer: number | undefined;
    let rescanNext = true;
    let loading = false;

    const load = async () => {
      if (loading || abort.signal.aborted) return;
      loading = true;
      const rescan = rescanNext;
      rescanNext = false;
      const result = await requestBatchSnapshot({
        environmentId,
        cwd,
        knownRevision: latest.current?.revision,
        rescan,
        signal: abort.signal,
      }).catch(() => null);
      loading = false;
      if (abort.signal.aborted) return;
      if (result === null) fail();
      else if (!result.unchanged) accept(result.snapshot);
      const busy = latest.current !== null && isBusy(latest.current);
      timer = window.setTimeout(load, busy ? BUSY_REFRESH_MS : IDLE_REFRESH_MS);
    };
    const loadNow = () => {
      rescanNext = true;
      window.clearTimeout(timer);
      void load();
    };

    void load();
    window.addEventListener("focus", loadNow);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", loadNow);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- an agent's edit or a refresh starts over with a fresh look at the project's files
  }, [environmentId, cwd, visible, workspaceMutationId, refreshes]);

  return { state, refresh: () => setRefreshes((count) => count + 1) };
}
