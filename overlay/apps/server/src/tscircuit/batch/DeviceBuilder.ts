/**
 * tscircuit batch: builds one device with the project's own `tsci build`, and reads back what
 * the build wrote: the errors, a few numbers about the board, and a render of it.
 */
import {
  BATCH_MAX_PROBLEMS,
  type BatchBuildProblem,
  type BatchDeviceBuild,
  type BatchToolchain,
} from "@t3tools/contracts";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../processRunner.ts";
import type { CatalogDevice } from "./DeviceCatalog.ts";

const MAX_CIRCUIT_JSON_BYTES = 96 * 1024 * 1024;
const MAX_LOG_BYTES = 256 * 1024;
const FAILURE_MAX_LENGTH = 400;
const PROBLEM_MAX_LENGTH = 400;

/** What a finished build leaves in a device's record. */
export type BuildOutput = Pick<
  BatchDeviceBuild,
  | "errorCount"
  | "warningCount"
  | "problems"
  | "failure"
  | "image"
  | "imageRevision"
  | "board"
  | "componentCount"
> & {
  readonly status: "passed" | "failed";
  /** When the build's circuit JSON was written, in milliseconds. Null when there is none. */
  readonly builtAt: number | null;
};

export interface ResolvedToolchain {
  readonly status: BatchToolchain;
  /** The command to run. Null when no `tsci` was found. */
  readonly command: string | null;
}

export class DeviceBuilder extends Context.Service<
  DeviceBuilder,
  {
    /** Finds `tsci`: the project's own install first, then the machine's. */
    readonly resolveToolchain: (
      workspaceRoot: string,
      projectDirectory: string,
    ) => Effect.Effect<ResolvedToolchain>;
    /**
     * Runs the build. A board with errors, a crash and a timeout are all outputs, not failures:
     * a caller only ever has a finished build to record. Interrupting it stops the process.
     */
    readonly build: (input: {
      readonly workspaceRoot: string;
      readonly device: CatalogDevice;
      readonly timeout: Duration.Input;
    }) => Effect.Effect<BuildOutput>;
    /** When the device's circuit JSON was last written, in milliseconds. Null when it has none. */
    readonly outputWrittenAt: (
      workspaceRoot: string,
      device: CatalogDevice,
    ) => Effect.Effect<number | null>;
    /** What a build already on disk says, whoever ran it. Null when the device was never built. */
    readonly readOutput: (
      workspaceRoot: string,
      device: CatalogDevice,
    ) => Effect.Effect<BuildOutput | null>;
  }
>()("t3/tscircuit/batch/DeviceBuilder") {}

const CircuitElement = Schema.Struct({
  type: Schema.String,
  message: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Unknown),
  height: Schema.optional(Schema.Unknown),
  num_layers: Schema.optional(Schema.Unknown),
});
const decodeCircuitJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(CircuitElement)),
);

const clampText = (text: string, maxLength: number) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The last lines of a build's log that say something, for a build that left no error list. */
function summarizeBuildLog(log: string): string {
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^Build (?:complete|exiting)\b/i.test(line));
  const tail = lines.slice(-4).join(" ");
  return clampText(
    tail === "" ? "The build stopped without saying why." : tail,
    FAILURE_MAX_LENGTH,
  );
}

/** Errors and the numbers a card shows, read from a build's circuit JSON. */
function summarizeCircuitJson(
  text: string,
): Pick<
  BuildOutput,
  "errorCount" | "warningCount" | "problems" | "board" | "componentCount"
> | null {
  const decoded = decodeCircuitJson(text);
  if (Option.isNone(decoded)) return null;
  const problems: BatchBuildProblem[] = [];
  let errorCount = 0;
  let warningCount = 0;
  let componentCount = 0;
  let board: BuildOutput["board"] = null;
  for (const element of decoded.value) {
    if (element.type.endsWith("_error")) {
      errorCount += 1;
      if (problems.length < BATCH_MAX_PROBLEMS) {
        problems.push({
          kind: clampText(element.type, 120),
          message: clampText(element.message ?? element.type, PROBLEM_MAX_LENGTH),
        });
      }
    } else if (element.type.endsWith("_warning")) {
      warningCount += 1;
    } else if (element.type === "source_component") {
      componentCount += 1;
    } else if (element.type === "pcb_board" && board === null) {
      const widthMm = finiteNumber(element.width);
      const heightMm = finiteNumber(element.height);
      const layers = finiteNumber(element.num_layers);
      if (widthMm !== null && heightMm !== null) {
        board = {
          widthMm,
          heightMm,
          layers: layers !== null && Number.isInteger(layers) && layers >= 1 ? layers : 2,
        };
      }
    }
  }
  return { errorCount, warningCount, problems, board, componentCount };
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;

  const localCommand = (directory: string) =>
    path.join(directory, "node_modules", ".bin", platform === "win32" ? "tsci.cmd" : "tsci");

  const resolveToolchain: DeviceBuilder["Service"]["resolveToolchain"] = Effect.fn(
    "DeviceBuilder.resolveToolchain",
  )(function* (workspaceRoot, projectDirectory) {
    const projectRoot = path.join(workspaceRoot, projectDirectory);
    for (const directory of new Set([projectRoot, workspaceRoot])) {
      const command = localCommand(directory);
      if (yield* fileSystem.exists(command).pipe(Effect.orElseSucceed(() => false))) {
        return { status: { status: "ready", source: "project" }, command } as const;
      }
    }
    const onPath = yield* resolveCommandPath("tsci").pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => null),
    );
    return onPath === null
      ? ({ status: { status: "missing", source: null }, command: null } as const)
      : ({ status: { status: "ready", source: "path" }, command: onPath } as const);
  });

  const outputWrittenAt: DeviceBuilder["Service"]["outputWrittenAt"] = Effect.fnUntraced(
    function* (workspaceRoot, device) {
      const stat = yield* fileSystem
        .stat(path.join(workspaceRoot, device.outputDirectory, "circuit.json"))
        .pipe(Effect.option);
      if (Option.isNone(stat) || stat.value.type !== "File") return null;
      return Option.match(stat.value.mtime, { onNone: () => 0, onSome: (time) => time.getTime() });
    },
  );

  const readOutput: DeviceBuilder["Service"]["readOutput"] = Effect.fn("DeviceBuilder.readOutput")(
    function* (workspaceRoot, device) {
      const outputDirectory = path.join(workspaceRoot, device.outputDirectory);
      const circuitJsonPath = path.join(outputDirectory, "circuit.json");
      const stat = yield* fileSystem.stat(circuitJsonPath).pipe(Effect.option);
      if (Option.isNone(stat) || stat.value.type !== "File") return null;
      const builtAt = Option.match(stat.value.mtime, {
        onNone: () => 0,
        onSome: (time) => time.getTime(),
      });

      const summary =
        Number(stat.value.size) > MAX_CIRCUIT_JSON_BYTES
          ? null
          : yield* fileSystem.readFileString(circuitJsonPath).pipe(
              Effect.map(summarizeCircuitJson),
              Effect.orElseSucceed(() => null),
            );

      const imagePath = path.join(outputDirectory, "pcb.png");
      const imageStat = yield* fileSystem.stat(imagePath).pipe(Effect.option);
      const hasImage = Option.isSome(imageStat) && imageStat.value.type === "File";
      const image = hasImage ? `${device.outputDirectory}/pcb.png` : null;
      const imageRevision = hasImage
        ? `${Number(imageStat.value.size)}-${Option.match(imageStat.value.mtime, {
            onNone: () => 0,
            onSome: (time) => time.getTime(),
          })}`
        : null;

      if (summary === null) {
        return {
          status: "failed",
          errorCount: 0,
          warningCount: 0,
          problems: [],
          failure: "The build's circuit JSON could not be read.",
          board: null,
          componentCount: null,
          image,
          imageRevision,
          builtAt,
        } satisfies BuildOutput;
      }
      return {
        status: summary.errorCount === 0 ? "passed" : "failed",
        ...summary,
        failure: null,
        image,
        imageRevision,
        builtAt,
      } satisfies BuildOutput;
    },
  );

  const withoutOutput = (failure: string): BuildOutput => ({
    status: "failed",
    errorCount: 0,
    warningCount: 0,
    problems: [],
    failure: clampText(failure, FAILURE_MAX_LENGTH),
    board: null,
    componentCount: null,
    image: null,
    imageRevision: null,
    builtAt: null,
  });

  const build: DeviceBuilder["Service"]["build"] = Effect.fn("DeviceBuilder.build")(function* ({
    workspaceRoot,
    device,
    timeout,
  }) {
    const toolchain = yield* resolveToolchain(workspaceRoot, device.projectDirectory);
    if (toolchain.command === null) {
      return withoutOutput(
        "tsci was not found. Install tscircuit in this project (npm install tscircuit) and build again.",
      );
    }
    const projectRoot = path.join(workspaceRoot, device.projectDirectory);
    const entry =
      device.projectDirectory === ""
        ? device.id
        : device.id.slice(device.projectDirectory.length + 1);
    // A crash leaves the last build's output in place; without this it would be read as this build's.
    const startedAt = yield* Clock.currentTimeMillis;

    const result = yield* processRunner
      .run({
        command: toolchain.command,
        args: ["build", entry, "--pcb-png"],
        cwd: projectRoot,
        timeout,
        timeoutBehavior: "timedOutResult",
        outputMode: "truncate",
        maxOutputBytes: MAX_LOG_BYTES,
        env: { CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
      })
      .pipe(Effect.result);

    if (result._tag === "Failure") {
      return withoutOutput(`tsci could not be started: ${result.failure.message}`);
    }
    if (result.success.timedOut) {
      return withoutOutput(
        `The build was stopped after ${Duration.format(Duration.fromInputUnsafe(timeout))}.`,
      );
    }

    const output = yield* readOutput(workspaceRoot, device);
    // Paths in what tsci prints read from the project's root, as every other path here does.
    const log = `${result.success.stdout}\n${result.success.stderr}`.replaceAll(
      `${workspaceRoot}${path.sep}`,
      "",
    );
    if (output === null || output.builtAt === null || output.builtAt < startedAt - 2_000) {
      return withoutOutput(summarizeBuildLog(log));
    }
    // tsci exits non-zero for some failures that are not elements of the circuit JSON.
    if (result.success.code !== 0 && output.errorCount === 0) {
      return { ...output, status: "failed", failure: summarizeBuildLog(log) };
    }
    return output;
  });

  return DeviceBuilder.of({ resolveToolchain, build, outputWrittenAt, readOutput });
});

export const layer = Layer.effect(DeviceBuilder, make);
