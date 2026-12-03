import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectListEntriesResult } from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { readPreparedConnection } from "~/state/session";
import { projectEnvironment } from "~/state/projects";

export async function readAltiumDirectory(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath: string,
  signal: AbortSignal,
): Promise<ProjectListEntriesResult | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }),
    { refresh: true, reportFailure: false, reportDefect: false, signal },
  );
  return result._tag === "Success" ? result.value : null;
}

export async function readAltiumFile(
  environmentId: EnvironmentId,
  cwd: string,
  path: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const connection = readPreparedConnection(environmentId);
  if (!connection) throw new Error("Connect to the project environment to open this file.");
  const resource = { _tag: "draft-workspace-file", cwd, path } as const;
  const result = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({ environmentId, input: { resource } }),
    { refresh: true, reportFailure: false, reportDefect: false, signal },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  const url = resolveAssetUrl(connection.httpBaseUrl, result.value.relativeUrl);
  if (!url) throw new Error(`Couldn’t open ${path}.`);
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Couldn’t read ${path} (HTTP ${response.status}).`);
  return response.arrayBuffer();
}
