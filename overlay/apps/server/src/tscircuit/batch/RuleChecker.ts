/**
 * tscircuit batch: runs rule checks. A check is a script in the project, so it runs in a process
 * of its own, as the boards do when `tsci build` runs them.
 */
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../../processRunner.ts";
import { BATCH_STATE_DIRECTORY, formatJsonFile } from "./batchFiles.ts";
import {
  CHECK_RUNNER_SOURCE,
  type CheckResults,
  type CheckRunnerInput,
  parseCheckOutput,
} from "./ruleFiles.ts";

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const CHECK_TIMEOUT = Duration.minutes(5);

export interface CheckRun extends CheckResults {
  /** Why no check could run at all. Null when they ran. */
  readonly unavailable: string | null;
}

export class RuleChecker extends Context.Service<
  RuleChecker,
  {
    /** Paths in `request` are absolute. Never fails: what went wrong is in the result. */
    readonly run: (input: {
      readonly workspaceRoot: string;
      readonly request: CheckRunnerInput;
    }) => Effect.Effect<CheckRun>;
  }
>()("t3/tscircuit/batch/RuleChecker") {}

const unavailable = (reason: string): CheckRun => ({
  found: new Map(),
  failures: new Map(),
  unavailable: reason,
});

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const random = yield* SecureRandom.SecureRandom;

  const findCommand = (name: string) =>
    resolveCommandPath(name).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => null),
    );

  const run: RuleChecker["Service"]["run"] = Effect.fn("RuleChecker.run")(function* ({
    workspaceRoot,
    request,
  }) {
    if (request.rules.length === 0 || request.devices.length === 0) {
      return { found: new Map(), failures: new Map(), unavailable: null };
    }
    // bun is what tsci itself runs on. A recent Node runs a check's TypeScript as well.
    const runtime = (yield* findCommand("bun")) ?? (yield* findCommand("node"));
    if (runtime === null) {
      return unavailable("Neither bun nor node was found on this machine to run the checks with.");
    }
    const directory = path.join(workspaceRoot, BATCH_STATE_DIRECTORY);
    const runner = path.join(directory, "check-runner.mjs");
    const inputFile = path.join(directory, `checks-${yield* random.uuidV4()}.json`);
    const written = yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(
        Effect.andThen(fileSystem.writeFileString(runner, CHECK_RUNNER_SOURCE)),
        Effect.andThen(fileSystem.writeFileString(inputFile, formatJsonFile(request))),
        Effect.result,
      );
    if (written._tag === "Failure") return unavailable("The checks could not be prepared.");

    const result = yield* processRunner
      .run({
        command: runtime,
        args: [runner, inputFile],
        cwd: workspaceRoot,
        timeout: CHECK_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        outputMode: "truncate",
        maxOutputBytes: MAX_OUTPUT_BYTES,
        env: { CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
      })
      .pipe(
        Effect.result,
        Effect.ensuring(fileSystem.remove(inputFile, { force: true }).pipe(Effect.ignore)),
      );
    if (result._tag === "Failure") {
      return unavailable(`The checks could not be started: ${result.failure.message}`);
    }
    if (result.success.timedOut) {
      return unavailable(`The checks were stopped after ${Duration.format(CHECK_TIMEOUT)}.`);
    }
    return { ...parseCheckOutput(result.success.stdout), unavailable: null };
  });

  return RuleChecker.of({ run });
});

export const layer = Layer.effect(RuleChecker, make);
