import type { EnvironmentId } from "@t3tools/contracts";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { createQuoteHistoryStore } from "./quoteHistory";

const OPTIONS = { refresh: true, reportDefect: false, reportFailure: false } as const;
export function projectQuoteHistory(environmentId: EnvironmentId, cwd: string) {
  return createQuoteHistoryStore({
    async list(directoryPath) {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } }),
        OPTIONS,
      );
      if (result._tag !== "Success")
        throw new Error("Could not read saved CircuitHub quotes from the project.");
      return {
        paths: result.value.entries.map((entry) => entry.path),
        truncated: result.value.truncated,
      };
    },
    async read(relativePath) {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({ environmentId, input: { cwd, relativePath } }),
        OPTIONS,
      );
      if (result._tag !== "Success" || result.value.truncated)
        throw new Error("Could not read a saved CircuitHub quote.");
      return result.value.contents;
    },
    async write(relativePath, contents) {
      const result = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.writeFile,
        { environmentId, input: { cwd, relativePath, contents } },
        { reportFailure: false },
      );
      if (result._tag !== "Success")
        throw new Error(
          "Quote received, but it could not be saved to the project. Check write permissions and retry saving.",
        );
    },
  });
}
