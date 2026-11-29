import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { readKiCadFiles } from "./kiCadFiles";
import type { KiCadResult } from "./kiCad.worker";
import { type LoadedProject, type ProjectFsMap, readWorkspacePreviewFile } from "./projectFsMap";

interface Preview {
  readonly rootSchematic: string | null;
  readonly project: LoadedProject | null;
  readonly viewerFiles: { fsMap: ProjectFsMap; mainComponentPath: string } | null;
  readonly error: string | null;
}

export function useKiCadPreview(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly relativePath: string;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}): Preview | null {
  const { environmentId, cwd, relativePath, visible, workspaceMutationId } = input;
  const [result, setResult] = useState<
    | (Preview & {
        cwd: string;
        path: string;
        environmentId: EnvironmentId;
        revision: string | null;
      })
    | null
  >(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the native files after agent edits and saves, then converts changes off the UI thread
  useEffect(() => {
    if (!cwd || !visible) return;
    const abort = new AbortController();
    let worker: Worker | undefined;
    let busy = false;
    let previous: ProjectFsMap | null = null;
    let poll = true;
    const publish = (
      project: LoadedProject | null,
      output: Preview["viewerFiles"],
      error: string | null,
      rootSchematic: string | null = null,
    ) => {
      if (!abort.signal.aborted)
        setResult({
          cwd,
          path: relativePath,
          environmentId,
          revision: workspaceMutationId,
          project,
          viewerFiles: output,
          error,
          rootSchematic,
        });
    };
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const files = await readKiCadFiles(relativePath, async (path) => {
          const file = await readWorkspacePreviewFile(environmentId, cwd, path, abort.signal);
          if (!file) throw new Error(`Couldn’t read ${path}.`);
          if (file.truncated) throw new Error(`${path} exceeds the 32 MiB preview limit.`);
          return file.exists === false ? null : file.contents;
        });
        if (abort.signal.aborted) return;
        const paths = Object.keys(files);
        if (
          previous &&
          Object.keys(previous).length === paths.length &&
          paths.every((p) => previous?.[p] === files[p])
        )
          return;
        previous = files;
        // Re-read larger designs on focus and after agent work, without repeatedly transferring them.
        poll = Object.values(files).reduce((size, text) => size + text.length, 0) < 2_000_000;
        const project = { fsMap: files, hashedFiles: null, truncated: false };
        worker?.terminate();
        const converter = new Worker(new URL("./kiCad.worker.ts", import.meta.url), {
          type: "module",
        });
        worker = converter;
        const onResult = (reply: KiCadResult) => {
          if (worker !== converter || abort.signal.aborted) return;
          converter.terminate();
          worker = undefined;
          if ("error" in reply) {
            publish(project, null, reply.error);
          } else {
            const mainComponentPath = `${relativePath}.circuit.json`;
            publish(
              project,
              { fsMap: { [mainComponentPath]: reply.json }, mainComponentPath },
              null,
              reply.rootSchematic,
            );
          }
        };
        worker.onmessage = (event: MessageEvent<KiCadResult>) => onResult(event.data);
        worker.onerror = (event) =>
          onResult({ error: event.message || "The KiCad converter could not start." });
        // A dedicated worker has a single recipient.
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        worker.postMessage({ path: relativePath, files });
      } catch (error) {
        previous = null;
        worker?.terminate();
        worker = undefined;
        publish(null, null, error instanceof Error ? error.message : String(error));
      } finally {
        busy = false;
      }
    };
    void load();
    window.addEventListener("focus", load);
    const interval = window.setInterval(() => {
      if (poll) void load();
    }, 3_000);
    return () => {
      abort.abort();
      worker?.terminate();
      window.removeEventListener("focus", load);
      window.clearInterval(interval);
    };
  }, [environmentId, cwd, relativePath, visible, workspaceMutationId]);

  return result?.cwd === cwd &&
    result?.path === relativePath &&
    result.environmentId === environmentId &&
    result.revision === workspaceMutationId
    ? result
    : null;
}
