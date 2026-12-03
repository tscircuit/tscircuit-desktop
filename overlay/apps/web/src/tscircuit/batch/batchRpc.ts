/**
 * tscircuit batch: the two requests the Devices tab makes of the environment that owns the
 * project folder. They go over the environment's own connection, so a remote project works too.
 */
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type BatchCommand,
  type BatchCommandResult,
  BatchError,
  type BatchSnapshotResult,
  type EnvironmentId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";

const isBatchError = Schema.is(BatchError);

const snapshotQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:tscircuit-batch:snapshot",
  tag: WS_METHODS.tscircuitBatchSnapshot,
});

const batchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:tscircuit-batch:command",
  tag: WS_METHODS.tscircuitBatchCommand,
});

/** The project's devices as they stand now. Null when the environment could not answer. */
export async function requestBatchSnapshot(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly knownRevision: string | undefined;
  readonly rescan: boolean;
  readonly signal: AbortSignal;
}): Promise<BatchSnapshotResult | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    snapshotQuery({
      environmentId: input.environmentId,
      input: {
        cwd: input.cwd,
        ...(input.knownRevision === undefined ? {} : { knownRevision: input.knownRevision }),
        ...(input.rescan ? { rescan: true } : {}),
      },
    }),
    { refresh: true, reportDefect: false, reportFailure: false, signal: input.signal },
  );
  return result._tag === "Success" ? result.value : null;
}

export type BatchCommandOutcome =
  | { readonly ok: true; readonly result: BatchCommandResult }
  | { readonly ok: false; readonly message: string };

export async function sendBatchCommand(
  environmentId: EnvironmentId,
  cwd: string,
  command: BatchCommand,
): Promise<BatchCommandOutcome> {
  const result = await runAtomCommand(
    appAtomRegistry,
    batchCommand,
    { environmentId, input: { cwd, command } },
    { reportFailure: false },
  );
  if (result._tag === "Success") return { ok: true, result: result.value };
  const failure = squashAtomCommandFailure(result);
  return {
    ok: false,
    // The server words its own refusals for a person; anything else is a lost connection.
    message: isBatchError(failure)
      ? failure.message
      : "The project's server could not be reached. Try again.",
  };
}
