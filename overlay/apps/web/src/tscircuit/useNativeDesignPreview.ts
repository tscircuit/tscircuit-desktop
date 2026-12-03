import { md5 } from "@noble/hashes/legacy";
import { altiumExtension } from "@t3tools/shared/altium";
import type { AltiumDocumentLink } from "./convertAltium";
import type { AltiumResult } from "./altium.worker";
import { readAltiumFile } from "./readAltiumFile";
import { resolveAltiumDocuments } from "./resolveAltiumDocuments";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { readKiCadFiles } from "./kiCadFiles";
import type { KiCadResult } from "./kiCad.worker";
import {
  type LoadedProject,
  type ProjectFsMap,
  readWorkspacePreviewDirectory,
  readWorkspacePreviewFile,
} from "./projectFsMap";

interface Preview {
  readonly documents: AltiumDocumentLink[] | null;
  readonly rootSchematic: string | null;
  readonly project: LoadedProject | null;
  readonly viewerFiles: { fsMap: ProjectFsMap; mainComponentPath: string } | null;
  readonly error: string | null;
}

export function useNativeDesignPreview(input: {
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
      documents: AltiumDocumentLink[] | null = null,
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
          documents,
        });
    };
    const readAndConvert = async () => {
      const input = altiumExtension(relativePath)
        ? {
            path: relativePath,
            bytes: await readAltiumFile(environmentId, cwd, relativePath, abort.signal),
          }
        : {
            path: relativePath,
            files: await readKiCadFiles(relativePath, async (path) => {
              const file = await readWorkspacePreviewFile(environmentId, cwd, path, abort.signal);
              if (!file) throw new Error(`Couldn’t read ${path}.`);
              if (file.truncated) throw new Error(`${path} exceeds the 32 MiB preview limit.`);
              return file.exists === false ? null : file.contents;
            }),
          };
      if (abort.signal.aborted) return;
      // Keep a fingerprint of binary inputs so the original buffer can move to the worker.
      const files = input.files ?? {
        [relativePath]: md5(new Uint8Array(input.bytes!)).join(","),
      };
      const paths = Object.keys(files);
      if (
        previous &&
        Object.keys(previous).length === paths.length &&
        paths.every((p) => previous?.[p] === files[p])
      )
        return;
      previous = files;
      // Re-read larger designs on focus and after agent work, without repeatedly transferring them.
      poll =
        (input.bytes?.byteLength ??
          Object.values(files).reduce((size, text) => size + text.length, 0)) < 2_000_000;
      const makeProject = (fsMap: ProjectFsMap): LoadedProject => ({
        fsMap,
        hashedFiles: null,
        truncated: false,
      });
      const project = input.files ? makeProject(input.files) : null;
      worker?.terminate();
      const converter = input.bytes
        ? new Worker(new URL("./altium.worker.ts", import.meta.url), { type: "module" })
        : new Worker(new URL("./kiCad.worker.ts", import.meta.url), { type: "module" });
      worker = converter;
      const onResult = async (reply: KiCadResult | AltiumResult) => {
        if (worker !== converter || abort.signal.aborted) return;
        converter.terminate();
        if (!("error" in reply) && "documents" in reply && reply.documents !== null) {
          try {
            reply = {
              ...reply,
              documents: await resolveAltiumDocuments(reply.documents, (directory) =>
                readWorkspacePreviewDirectory(environmentId, cwd, directory, abort.signal),
              ),
            };
          } catch (error) {
            previous = null;
            reply = { error: error instanceof Error ? error.message : String(error) };
          }
          if (worker !== converter || abort.signal.aborted) return;
        }
        worker = undefined;
        if ("error" in reply) {
          publish(project, null, reply.error);
        } else {
          const mainComponentPath = `${relativePath}.circuit.json`;
          publish(
            "source" in reply
              ? makeProject(reply.source === null ? {} : { [relativePath]: reply.source })
              : project,
            reply.json === null
              ? null
              : { fsMap: { [mainComponentPath]: reply.json }, mainComponentPath },
            null,
            "rootSchematic" in reply ? reply.rootSchematic : null,
            "documents" in reply ? reply.documents : null,
          );
        }
      };
      worker.onmessage = (event: MessageEvent<KiCadResult | AltiumResult>) =>
        void onResult(event.data);
      worker.onerror = (event) =>
        void onResult({ error: event.message || "The design converter could not start." });
      worker.postMessage(input, input.bytes ? [input.bytes] : []);
    };
    const load = () => {
      if (busy) return;
      busy = true;
      void readAndConvert()
        .catch((error: unknown) => {
          previous = null;
          worker?.terminate();
          worker = undefined;
          publish(null, null, error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          busy = false;
        });
    };
    load();
    window.addEventListener("focus", load);
    const interval = window.setInterval(() => {
      if (poll) load();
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
