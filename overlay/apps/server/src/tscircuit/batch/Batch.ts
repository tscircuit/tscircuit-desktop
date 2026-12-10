/**
 * tscircuit batch: one project, many devices. Lists a project's devices with the state of each
 * one's build, runs builds a few at a time, and keeps what the project says about its devices.
 * The Devices tab and the agent's tools both go through this service.
 */
import * as NodeOS from "node:os";

import {
  BATCH_MAX_PANEL_BOARDS,
  BatchError,
  type BatchCommand,
  type BatchCommandInput,
  type BatchCommandResult,
  type BatchDevice,
  type BatchDeviceAgent,
  type BatchDeviceBuild,
  type BatchDeviceRuleResult,
  type BatchAgentStep,
  type BatchDeviceSelection,
  type BatchRule,
  type BatchSnapshot,
  type BatchSnapshotInput,
  type BatchSnapshotResult,
  type BatchToolchain,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../../processRunner.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import {
  type AgentGoal,
  type AgentTier,
  devicePrompt,
  failureFeedback,
  goalLabel,
  ladderFrom,
  type SettledJob,
  settledReport,
  stepAfterFailure,
} from "./agentJobs.ts";
import {
  agentConcurrencyOf,
  agentTimeoutMinutesOf,
  BATCH_MANIFEST_FILE,
  BATCH_STATE_DIRECTORY,
  BATCH_STATE_FILE,
  type BatchManifest,
  buildConcurrencyOf,
  buildTimeoutMinutesOf,
  type PersistedBuild,
  type PersistedDevice,
  formatJsonFile,
  patchJsonObjectFile,
  readManifest,
  readPersistedDevices,
  writePersistedDevices,
} from "./batchFiles.ts";
import * as DeviceAgents from "./DeviceAgents.ts";
import * as DeviceBuilder from "./DeviceBuilder.ts";
import * as DeviceCatalog from "./DeviceCatalog.ts";
import { componentNameFor, newDevicePaths } from "./deviceFiles.ts";
import {
  DEFAULT_PANEL_OPTIONS,
  layOutPanels,
  PANEL_MARKER,
  type PanelBoard,
  panelFiles,
  panelItems,
  panelMetadataFile,
  panelSource,
} from "./panelLayout.ts";
import * as RuleChecker from "./RuleChecker.ts";
import {
  CHECK_TEMPLATE,
  describeRule,
  isRuleId,
  MAX_RULES,
  ruleAppliesTo,
  ruleFilePaths,
  RULES_DIRECTORY,
  waiverReason,
} from "./ruleFiles.ts";

/** A snapshot looks at the project's files again when its last look is older than this. */
const RESCAN_AFTER_MS = 15_000;
const SAVE_EVERY = Duration.millis(750);
/** How often, at most, the agents at work are asked what they are doing, and how many at once. */
const ACTIVITY_REFRESH_MS = 1_500;
const ACTIVITY_READS = 4;
const MAX_SKIPPED_REPORTED = 100;
/** What a device's record says of agent work that was cut short by the app closing. */
const CUT_SHORT = "The app closed while this was running.";

export class Batch extends Context.Service<
  Batch,
  {
    readonly snapshot: (
      input: BatchSnapshotInput,
    ) => Effect.Effect<BatchSnapshotResult, BatchError>;
    readonly command: (input: BatchCommandInput) => Effect.Effect<BatchCommandResult, BatchError>;
    /** Whether the folder is a batch project's. Does not look at its devices. */
    readonly isBatchProject: (cwd: string) => Effect.Effect<boolean>;
    /** Completes once the project has no build waiting or running. */
    readonly awaitBuilds: (cwd: string) => Effect.Effect<void, BatchError>;
    /** Completes once no device in the project has an agent waiting or working. */
    readonly awaitAgents: (cwd: string) => Effect.Effect<void, BatchError>;
    /** Builds devices and waits for those builds, for a caller that wants the results at once. */
    readonly buildAndWait: (input: {
      readonly cwd: string;
      readonly devices: BatchDeviceSelection;
      readonly force?: boolean | undefined;
      readonly timeout: Duration.Duration;
    }) => Effect.Effect<
      {
        readonly result: BatchCommandResult;
        readonly snapshot: BatchSnapshot;
        /** Builds still waiting or running when the time was up. */
        readonly unfinished: number;
      },
      BatchError
    >;
  }
>()("t3/tscircuit/batch/Batch") {}

/** Runs a request against the service, or fails it where the server was put together without one. */
export const orUnavailable = <A>(
  service: Option.Option<Batch["Service"]>,
  use: (batch: Batch["Service"]) => Effect.Effect<A, BatchError>,
): Effect.Effect<A, BatchError> =>
  Option.match(service, {
    onNone: () =>
      Effect.fail(
        new BatchError({
          reason: "workspace_unavailable",
          message: "Devices are not available on this server.",
        }),
      ),
    onSome: use,
  });

interface BuildJob {
  status: "queued" | "building";
  /** Jobs start in the order they were asked for, across projects. */
  readonly sequence: number;
  startedAt: number | null;
  fiber: Fiber.Fiber<unknown> | null;
  cancelled: boolean;
  recorded: boolean;
  /**
   * A panel routes every board on it in one process, which takes several gigabytes, so it
   * builds with the machine to itself.
   */
  readonly alone: boolean;
  /** Completed when the build has ended and what it found is in the device's record. */
  readonly done: Deferred.Deferred<void>;
}

/** The devices one request sent to agents. The chat hears once, when the last of them ends. */
interface AgentDispatch {
  readonly chat: DeviceAgents.AgentChat;
  readonly report: boolean;
  remaining: number;
  readonly settled: Array<SettledJob>;
}

/** The devices handed to agents since agents last had nothing to do. */
interface AgentRun {
  readonly id: string;
  readonly startedAt: number;
  finishedAt: number | null;
}

interface AgentJob {
  readonly deviceId: string;
  readonly sequence: number;
  readonly runId: string;
  /** Every turn so far, oldest first. The last is the one going on. */
  readonly steps: Array<BatchAgentStep>;
  readonly dispatch: AgentDispatch;
  readonly goal: AgentGoal;
  readonly ladder: ReadonlyArray<AgentTier>;
  readonly queuedAt: number;
  status: "queued" | "working" | "checking";
  tierIndex: number;
  attemptsAtTier: number;
  attempts: number;
  threadId: ThreadId | null;
  /** The tier the thread's agent runs at. A device that moves up a tier gets a new thread. */
  threadTierIndex: number | null;
  /** The turn going on, and the last line read of what its agent is doing. */
  turn: DeviceAgents.AgentTurn | null;
  activity: string | null;
  fiber: Fiber.Fiber<unknown> | null;
  stopped: boolean;
}

interface LoadedRule {
  readonly rule: BatchRule;
  /** Names the check script by its content. Null for a rule without one. */
  readonly checkVersion: string | null;
}

interface Workspace {
  readonly root: string;
  /** One look at the project's files at a time. */
  readonly scanLock: Semaphore.Semaphore;
  catalog: DeviceCatalog.CatalogScan;
  /** When the last look at the project's files began and ended. Null before the first. */
  scan: { readonly startedAt: number; readonly finishedAt: number } | null;
  /** Whether the project has the batch file, as of the last look. */
  enabled: boolean;
  loaded: boolean;
  records: Map<string, PersistedDevice>;
  jobs: Map<string, BuildJob>;
  /** Completed when the last waiting or running build is gone. */
  idleWaiters: Array<Deferred.Deferred<void>>;
  agentJobs: Map<string, AgentJob>;
  agentRun: AgentRun | null;
  agentIdleWaiters: Array<Deferred.Deferred<void>>;
  rules: ReadonlyArray<LoadedRule>;
  /** Rules whose check could not be loaded, with why. */
  checkFailures: Map<string, string>;
  /** Why no check can run here at all. Null when they can. */
  checksUnavailable: string | null;
  manifest: BatchManifest;
  toolchain: BatchToolchain;
  /** Goes up with every change a snapshot could show. */
  version: number;
  /** When the agents at work were last asked what they are doing. */
  activityReadAt: number;
  cached: { readonly version: number; readonly snapshot: BatchSnapshot } | null;
  unsaved: boolean;
}

const toIso = (milliseconds: number) => DateTime.formatIso(DateTime.makeUnsafe(milliseconds));

/** A short, stable name for a snapshot's content. Not a security boundary. */
function contentRevision(text: string): string {
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return `${(low >>> 0).toString(16).padStart(8, "0")}${(high >>> 0).toString(16).padStart(8, "0")}`;
}

const NO_BUILD: BatchDeviceBuild = {
  status: "none",
  stale: false,
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  errorCount: 0,
  warningCount: 0,
  problems: [],
  failure: null,
  outputDirectory: null,
  image: null,
  imageRevision: null,
  board: null,
  componentCount: null,
};

function describeBuild(
  device: DeviceCatalog.CatalogDevice,
  record: PersistedBuild | undefined,
  job: BuildJob | undefined,
): BatchDeviceBuild {
  const last: BatchDeviceBuild =
    record === undefined
      ? NO_BUILD
      : {
          status: record.status,
          stale: record.fingerprint !== device.fingerprint,
          startedAt: record.startedAt,
          finishedAt: record.finishedAt,
          durationMs:
            record.durationMs === null ? null : Math.max(0, Math.round(record.durationMs)),
          errorCount: record.errorCount,
          warningCount: record.warningCount,
          problems: record.problems,
          failure: record.failure,
          outputDirectory: device.outputDirectory,
          image: record.image,
          imageRevision: record.imageRevision,
          board:
            record.board === null
              ? null
              : { ...record.board, layers: Math.max(1, Math.round(record.board.layers)) },
          componentCount: record.componentCount,
        };
  if (job === undefined) return last;
  // The last build's render and numbers stay on the card while the next one runs.
  return {
    ...last,
    status: job.status,
    startedAt: job.startedAt === null ? null : toIso(job.startedAt),
    finishedAt: null,
    durationMs: null,
  };
}

const placeholderBoard = (slug: string, title: string) =>
  `${DeviceCatalog.PLACEHOLDER_MARKER}\n` +
  `// ${title}: not designed yet. What it must be is in brief.md, beside this file.\n` +
  `export const ${componentNameFor(slug)} = () => <board width="20mm" height="20mm" />;\n\n` +
  `export default ${componentNameFor(slug)};\n`;

/** A job's agent work as its record holds it: all but what the agent is doing right now. */
const agentRecordOf = (job: AgentJob): Omit<BatchDeviceAgent, "activity"> => {
  const tier = job.ladder[job.tierIndex] ?? job.ladder[job.ladder.length - 1];
  return {
    status: job.status,
    runId: job.runId,
    steps: job.steps.map((step) => ({ ...step })),
    tierId: tier?.id ?? null,
    tierLabel: tier?.label ?? "Chat model",
    model: tier?.modelSelection.model ?? "",
    attempts: job.attempts,
    purpose: goalLabel(job.goal),
    threadId: job.threadId,
    startedAt: toIso(job.queuedAt),
    finishedAt: null,
    summary: null,
  };
};

const describeAgent = (job: AgentJob): BatchDeviceAgent => ({
  ...agentRecordOf(job),
  activity: job.turn === null ? null : job.activity,
});

const clampText = (text: string, maxLength: number) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;

const make = Effect.gen(function* () {
  const catalog = yield* DeviceCatalog.DeviceCatalog;
  const builder = yield* DeviceBuilder.DeviceBuilder;
  const checker = yield* RuleChecker.RuleChecker;
  const agents = yield* DeviceAgents.DeviceAgents;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;

  const workspaces = new Map<string, Workspace>();
  let jobSequence = 0;
  let runSequence = 0;
  const cpuCount = NodeOS.availableParallelism();
  const jobScope = yield* Scope.make("parallel");
  yield* Effect.addFinalizer(() => Scope.close(jobScope, Exit.void));

  const readText = (absolutePath: string) =>
    fileSystem.readFileString(absolutePath).pipe(
      Effect.map((text): string | null => text),
      Effect.orElseSucceed(() => null),
    );

  const ioFailed = (message: string) => (cause: unknown) =>
    new BatchError({ reason: "io_failed", message, cause });

  const writeText = (absolutePath: string, text: string) =>
    fileSystem
      .makeDirectory(path.dirname(absolutePath), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(absolutePath, text)));

  const touch = (workspace: Workspace, options?: { readonly save?: boolean }) => {
    workspace.version += 1;
    if (options?.save) workspace.unsaved = true;
  };

  const release = (waiters: ReadonlyArray<Deferred.Deferred<void>>) =>
    Effect.forEach(waiters, (waiter) => Deferred.succeed(waiter, undefined), { discard: true });

  const removeJob = (workspace: Workspace, deviceId: string) =>
    Effect.suspend(() => {
      const job = workspace.jobs.get(deviceId);
      workspace.jobs.delete(deviceId);
      const waiters = job === undefined ? [] : [job.done];
      if (workspace.jobs.size === 0) {
        waiters.push(...workspace.idleWaiters);
        workspace.idleWaiters = [];
      }
      return release(waiters);
    });

  const save = Effect.fn("Batch.save")(
    function* (workspace: Workspace) {
      if (!workspace.unsaved) return;
      workspace.unsaved = false;
      const directory = path.join(workspace.root, BATCH_STATE_DIRECTORY);
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const ignoreFile = path.join(directory, ".gitignore");
      if (!(yield* fileSystem.exists(ignoreFile)))
        yield* fileSystem.writeFileString(ignoreFile, "*\n");
      // Written beside the file and moved over it, so a crash never leaves half a file.
      const target = path.join(workspace.root, BATCH_STATE_FILE);
      yield* fileSystem.writeFileString(`${target}.tmp`, writePersistedDevices(workspace.records));
      yield* fileSystem.rename(`${target}.tmp`, target);
    },
    Effect.ignoreCause({ log: true }),
  );

  const saveAll = Effect.suspend(() =>
    Effect.forEach([...workspaces.values()], save, { discard: true }),
  );
  yield* saveAll.pipe(Effect.delay(SAVE_EVERY), Effect.forever, Effect.forkScoped);
  yield* Effect.addFinalizer(() => saveAll);

  const openWorkspace = Effect.fn("Batch.openWorkspace")(function* (cwd: string) {
    const root = yield* workspacePaths.normalizeWorkspaceRoot(cwd).pipe(
      Effect.mapError(
        (cause) =>
          new BatchError({
            reason: "workspace_unavailable",
            message: "This project's folder could not be opened.",
            cause,
          }),
      ),
    );
    const existing = workspaces.get(root);
    if (existing) return existing;
    const workspace: Workspace = {
      root,
      scanLock: yield* Semaphore.make(1),
      catalog: { devices: [], truncated: false },
      scan: null,
      enabled: false,
      loaded: false,
      records: new Map(),
      jobs: new Map(),
      idleWaiters: [],
      agentJobs: new Map(),
      agentRun: null,
      agentIdleWaiters: [],
      rules: [],
      checkFailures: new Map(),
      checksUnavailable: null,
      manifest: {},
      toolchain: { status: "missing", source: null },
      version: 0,
      activityReadAt: 0,
      cached: null,
      unsaved: false,
    };
    // Two first requests for one project must share the entry, so it is claimed before any read.
    workspaces.set(root, workspace);
    return workspace;
  });

  const findDevice = (workspace: Workspace, deviceId: string) =>
    workspace.catalog.devices.find((candidate) => candidate.id === deviceId);

  /** Brings a device's record in line with the build output on disk, whoever wrote it. */
  const reconcileOutput = Effect.fnUntraced(function* (
    workspace: Workspace,
    device: DeviceCatalog.CatalogDevice,
  ) {
    if (workspace.jobs.has(device.id)) return false;
    const record = workspace.records.get(device.id);
    const writtenAt = yield* builder.outputWrittenAt(workspace.root, device);
    if (record?.build?.outputWrittenAt === writtenAt) return false;
    if (writtenAt === null) {
      // The output was deleted. A record of it would point at a render that is gone.
      if (record?.build === undefined) return false;
      const { build: _build, ...rest } = record;
      workspace.records.set(device.id, rest);
      return true;
    }
    const output = yield* builder.readOutput(workspace.root, device);
    if (output === null) return false;
    const { status, builtAt: _builtAt, ...summary } = output;
    workspace.records.set(device.id, {
      ...record,
      build: {
        ...summary,
        status,
        // A build made after the last edit was made from the sources as they are now.
        fingerprint: writtenAt >= device.sourcesModifiedAt ? device.fingerprint : "unknown",
        startedAt: toIso(writtenAt),
        finishedAt: toIso(writtenAt),
        durationMs: null,
        outputWrittenAt: writtenAt,
      },
    });
    return true;
  });

  const loadRules = Effect.fn("Batch.loadRules")(function* (workspace: Workspace) {
    const entries = yield* fileSystem
      .readDirectoryEntries(path.join(workspace.root, RULES_DIRECTORY))
      .pipe(Effect.orElseSucceed(() => []));
    const ids = entries
      .filter((entry) => entry.type === "Directory" && isRuleId(entry.name))
      .map((entry) => entry.name)
      .toSorted()
      .slice(0, MAX_RULES);
    const loaded = yield* Effect.forEach(
      ids,
      Effect.fnUntraced(function* (id) {
        const files = ruleFilePaths(id);
        const [definition, requirement, check] = yield* Effect.forEach(
          [files.definition, files.requirement, files.check],
          (file) => readText(path.join(workspace.root, file)),
        );
        // A folder with none of a rule's files is somebody else's folder.
        if (definition == null && requirement == null && check == null) return null;
        return {
          rule: describeRule({
            id,
            definition: definition ?? null,
            requirement: requirement ?? null,
            hasCheck: check != null,
            checkFailure: null,
          }),
          checkVersion: check == null ? null : contentRevision(check),
        } satisfies LoadedRule;
      }),
      { concurrency: 8 },
    );
    return loaded.filter((rule) => rule !== null);
  });

  const scan = Effect.fn("Batch.scan")(function* (workspace: Workspace, force: boolean) {
    const requestedAt = yield* Clock.currentTimeMillis;
    yield* workspace.scanLock.withPermits(1)(
      Effect.gen(function* () {
        // A forced look is only spared by one that began after it was asked for.
        const fresh =
          workspace.scan !== null &&
          (force
            ? workspace.scan.startedAt > requestedAt
            : requestedAt - workspace.scan.finishedAt < RESCAN_AFTER_MS);
        if (fresh) return;
        const startedAt = yield* Clock.currentTimeMillis;
        const manifest = yield* readText(path.join(workspace.root, BATCH_MANIFEST_FILE));
        workspace.enabled = manifest !== null;
        workspace.manifest = readManifest(manifest);
        if (!workspace.enabled) {
          // An ordinary project's board files are not this service's to list or build.
          workspace.catalog = { devices: [], truncated: false };
          workspace.rules = [];
          workspace.scan = { startedAt, finishedAt: yield* Clock.currentTimeMillis };
          touch(workspace);
          return;
        }
        if (!workspace.loaded) {
          workspace.records = readPersistedDevices(
            yield* readText(path.join(workspace.root, BATCH_STATE_FILE)),
          );
          workspace.loaded = true;
        }
        const found = yield* catalog.scan(workspace.root);
        workspace.catalog = found;
        workspace.rules = yield* loadRules(workspace);
        workspace.toolchain = (yield* builder.resolveToolchain(workspace.root, "")).status;

        const present = new Set(found.devices.map((device) => device.id));
        const gone = [...workspace.records.keys()].filter(
          (id) => !present.has(id) && !workspace.jobs.has(id) && !workspace.agentJobs.has(id),
        );
        for (const id of gone) workspace.records.delete(id);
        const recordsChanged = gone.length > 0;
        const reconciled = yield* Effect.forEach(
          found.devices,
          (device) => reconcileOutput(workspace, device),
          { concurrency: 8 },
        );
        workspace.scan = { startedAt, finishedAt: yield* Clock.currentTimeMillis };
        touch(workspace, { save: recordsChanged || reconciled.some(Boolean) });
      }),
    );
  });

  /** Check results that still describe the device: same build output, same check script. */
  const describeRules = (
    workspace: Workspace,
    device: DeviceCatalog.CatalogDevice,
    record: PersistedDevice | undefined,
  ): BatchDeviceRuleResult[] => {
    if (device.kind !== "device") return [];
    const results: BatchDeviceRuleResult[] = [];
    for (const { rule, checkVersion } of workspace.rules) {
      if (!ruleAppliesTo(rule.scope, device)) continue;
      const waived = waiverReason(rule, device.id);
      if (waived !== null) {
        results.push({ ruleId: rule.id, outcome: "waived", detail: waived });
        continue;
      }
      const stored = record?.rules?.find((result) => result.ruleId === rule.id);
      if (
        stored !== undefined &&
        stored.checkVersion === checkVersion &&
        stored.outputWrittenAt === record?.build?.outputWrittenAt
      ) {
        results.push({ ruleId: rule.id, outcome: stored.outcome, detail: stored.detail });
      }
    }
    return results;
  };

  const describe = (workspace: Workspace): BatchSnapshot => {
    if (workspace.cached?.version === workspace.version) return workspace.cached.snapshot;
    const devices = workspace.catalog.devices.map((device): BatchDevice => {
      const record = workspace.records.get(device.id);
      const agentJob = workspace.agentJobs.get(device.id);
      return {
        id: device.id,
        name: device.name,
        kind: device.kind,
        description: device.description,
        tags: device.tags,
        quantity: device.quantity,
        hasBrief: device.hasBrief,
        planned: device.placeholder,
        build: describeBuild(device, record?.build, workspace.jobs.get(device.id)),
        agent:
          agentJob !== undefined
            ? describeAgent(agentJob)
            : record?.agent === undefined
              ? null
              : { ...record.agent, activity: null },
        rules: describeRules(workspace, device, record),
        panel: device.panel,
      };
    });
    const jobs = [...workspace.jobs.values()];
    const agentJobs = [...workspace.agentJobs.values()];
    const body = {
      enabled: workspace.enabled,
      devices,
      truncated: workspace.catalog.truncated,
      builds: {
        running: jobs.filter((job) => job.status === "building").length,
        queued: jobs.filter((job) => job.status === "queued").length,
        concurrency: buildConcurrencyOf(workspace.manifest, cpuCount),
      },
      agents: {
        working: agentJobs.filter((job) => job.status !== "queued").length,
        queued: agentJobs.filter((job) => job.status === "queued").length,
        concurrency: agentConcurrencyOf(workspace.manifest),
        run:
          workspace.agentRun === null
            ? null
            : {
                id: workspace.agentRun.id,
                startedAt: toIso(workspace.agentRun.startedAt),
                finishedAt:
                  workspace.agentRun.finishedAt === null
                    ? null
                    : toIso(workspace.agentRun.finishedAt),
              },
      },
      toolchain: workspace.toolchain,
      tiers: workspace.manifest.tiers ?? [],
      rules: workspace.rules.map(({ rule }) => ({
        ...rule,
        checkFailure: rule.hasCheck
          ? (workspace.checksUnavailable ?? workspace.checkFailures.get(rule.id) ?? null)
          : null,
      })),
    } satisfies Omit<BatchSnapshot, "revision">;
    const snapshot = { revision: contentRevision(JSON.stringify(body)), ...body };
    workspace.cached = { version: workspace.version, snapshot };
    return snapshot;
  };

  /**
   * Reads what each agent at work is doing. Only a snapshot asks, so nothing is read while nobody
   * is looking, and no more often than `ACTIVITY_REFRESH_MS` however many are.
   */
  const refreshActivity = Effect.fn("Batch.refreshActivity")(function* (workspace: Workspace) {
    const now = yield* Clock.currentTimeMillis;
    if (now - workspace.activityReadAt < ACTIVITY_REFRESH_MS) return;
    workspace.activityReadAt = now;
    const working = [...workspace.agentJobs.values()].flatMap((job) =>
      job.turn === null ? [] : [{ job, turn: job.turn }],
    );
    const lines = yield* Effect.forEach(working, ({ turn }) => agents.activity(turn), {
      concurrency: ACTIVITY_READS,
    });
    let changed = false;
    working.forEach(({ job, turn }, index) => {
      // Agents name files by their full path. Here every path reads from the project's root.
      const line = lines[index]?.replaceAll(`${workspace.root}${path.sep}`, "") ?? null;
      // The turn may have ended while it was read.
      if (job.turn !== turn || job.activity === line) return;
      job.activity = line;
      changed = true;
    });
    if (changed) touch(workspace);
  });

  const snapshot: Batch["Service"]["snapshot"] = Effect.fn("Batch.snapshot")(function* (input) {
    const workspace = yield* openWorkspace(input.cwd);
    yield* scan(workspace, input.rescan === true);
    yield* refreshActivity(workspace);
    const current = describe(workspace);
    return input.knownRevision === current.revision
      ? ({ unchanged: true, revision: current.revision } as const)
      : ({ unchanged: false, snapshot: current } as const);
  });

  /**
   * Runs the rules' checks on the devices' built boards and records what each found. A pair
   * whose result still stands is not checked again unless `force` says so.
   */
  const runChecks = Effect.fn("Batch.runChecks")(function* (
    workspace: Workspace,
    devices: ReadonlyArray<DeviceCatalog.CatalogDevice>,
    options?: { readonly ruleIds?: ReadonlyArray<string> | undefined; readonly force?: boolean },
  ) {
    const rules = workspace.rules.filter(
      (loaded) =>
        loaded.checkVersion !== null &&
        (options?.ruleIds === undefined || options.ruleIds.includes(loaded.rule.id)),
    );
    const pending = devices.flatMap((device) => {
      const build = workspace.records.get(device.id)?.build;
      const writtenAt = build?.outputWrittenAt ?? null;
      // A build that never finished left an older build's circuit JSON, which is not this board.
      if (device.kind !== "device" || build === undefined || writtenAt === null) return [];
      if (build.status === "cancelled" || build.failure !== null) return [];
      const stored = workspace.records.get(device.id)?.rules ?? [];
      const ruleIds = rules
        .filter(
          ({ rule, checkVersion }) =>
            ruleAppliesTo(rule.scope, device) &&
            waiverReason(rule, device.id) === null &&
            (options?.force === true ||
              !stored.some(
                (result) =>
                  result.ruleId === rule.id &&
                  result.checkVersion === checkVersion &&
                  result.outputWrittenAt === writtenAt,
              )),
        )
        .map(({ rule }) => rule.id);
      return ruleIds.length === 0 ? [] : [{ device, writtenAt, ruleIds }];
    });
    if (pending.length === 0) return 0;

    const versions = new Map(rules.map((loaded) => [loaded.rule.id, loaded.checkVersion ?? ""]));
    const ran = yield* checker.run({
      workspaceRoot: workspace.root,
      request: {
        rules: rules.map(({ rule }) => ({
          id: rule.id,
          check: path.join(workspace.root, ruleFilePaths(rule.id).check),
        })),
        devices: pending.map(({ device, ruleIds }) => ({
          id: device.id,
          name: device.name,
          tags: device.tags,
          circuitJson: path.join(workspace.root, device.outputDirectory, "circuit.json"),
          ruleIds,
        })),
      },
    });
    workspace.checksUnavailable = ran.unavailable;
    for (const { rule } of rules) {
      const failure = ran.failures.get(rule.id);
      if (failure === undefined) workspace.checkFailures.delete(rule.id);
      else workspace.checkFailures.set(rule.id, failure);
    }
    let checked = 0;
    for (const { device, writtenAt, ruleIds } of pending) {
      const record = workspace.records.get(device.id);
      // A build that ended while the checks ran has output these results do not describe.
      if (record?.build?.outputWrittenAt !== writtenAt) continue;
      const kept = (record.rules ?? []).filter((result) => !ruleIds.includes(result.ruleId));
      const added = ruleIds.flatMap((ruleId) => {
        const found = ran.found.get(ruleId);
        if (found === undefined || !found.has(device.id)) return [];
        const detail = found.get(device.id) ?? null;
        return [
          {
            ruleId,
            outcome: detail === null ? ("pass" as const) : ("fail" as const),
            detail,
            outputWrittenAt: writtenAt,
            checkVersion: versions.get(ruleId) ?? "",
          },
        ];
      });
      checked += added.length;
      workspace.records.set(device.id, { ...record, rules: [...kept, ...added] });
    }
    touch(workspace, { save: true });
    return checked;
  });

  const runningBuilds = (workspace: Workspace) =>
    [...workspace.jobs.values()].filter((job) => job.status === "building").length;

  const recordBuild = Effect.fnUntraced(function* (
    workspace: Workspace,
    device: DeviceCatalog.CatalogDevice,
    job: BuildJob,
    output: DeviceBuilder.BuildOutput | "cancelled" | "crashed",
  ) {
    const finishedAt = yield* Clock.currentTimeMillis;
    const startedAt = job.startedAt ?? finishedAt;
    const times = {
      fingerprint: device.fingerprint,
      startedAt: toIso(startedAt),
      finishedAt: toIso(finishedAt),
      durationMs: finishedAt - startedAt,
      outputWrittenAt: yield* builder.outputWrittenAt(workspace.root, device),
    };
    const previous = workspace.records.get(device.id);
    const withoutOutput = (status: "failed" | "cancelled", failure: string | null) => ({
      status,
      errorCount: 0,
      warningCount: 0,
      problems: [],
      failure,
      // A build that never finished leaves the last one's render to look at.
      image: previous?.build?.image ?? null,
      imageRevision: previous?.build?.imageRevision ?? null,
      board: previous?.build?.board ?? null,
      componentCount: previous?.build?.componentCount ?? null,
    });
    let build: PersistedBuild;
    if (output === "cancelled") {
      build = { ...withoutOutput("cancelled", null), ...times };
    } else if (output === "crashed") {
      build = { ...withoutOutput("failed", "The build stopped unexpectedly."), ...times };
    } else {
      const { builtAt: _builtAt, ...summary } = output;
      build = { ...summary, ...times };
    }
    job.recorded = true;
    workspace.records.set(device.id, { ...previous, build });
    touch(workspace, { save: true });
  });

  /** Starts queued builds, oldest first, while the machine and each project have room. */
  const startBuilds: Effect.Effect<void> = Effect.suspend(() =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const started: Array<{
        readonly workspace: Workspace;
        readonly device: DeviceCatalog.CatalogDevice;
        readonly job: BuildJob;
      }> = [];
      for (;;) {
        const all = [...workspaces.values()];
        const running = all.flatMap((workspace) =>
          [...workspace.jobs.values()].filter((job) => job.status === "building"),
        );
        if (running.length >= cpuCount || running.some((job) => job.alone)) break;
        let next: { workspace: Workspace; id: string; job: BuildJob } | null = null;
        for (const workspace of all) {
          if (runningBuilds(workspace) >= buildConcurrencyOf(workspace.manifest, cpuCount))
            continue;
          for (const [id, job] of workspace.jobs) {
            if (job.status !== "queued") continue;
            if (next === null || job.sequence < next.job.sequence) next = { workspace, id, job };
          }
        }
        if (next === null) break;
        // The builds behind it wait too, or a steady stream of them would never let it start.
        if (next.job.alone && running.length > 0) break;
        const { workspace, id, job } = next;
        const device = findDevice(workspace, id);
        if (device === undefined) {
          // The board file went away while its build waited.
          yield* removeJob(workspace, id);
          touch(workspace);
          continue;
        }
        job.status = "building";
        job.startedAt = now;
        touch(workspace);
        started.push({ workspace, device, job });
      }
      for (const { workspace, device, job } of started) {
        const fiber = yield* builder
          .build({
            workspaceRoot: workspace.root,
            device,
            timeout: Duration.minutes(buildTimeoutMinutesOf(workspace.manifest)),
          })
          .pipe(
            Effect.flatMap((output) => recordBuild(workspace, device, job, output)),
            // Part of the build: whoever waits for it reads the rules' results with the errors.
            Effect.andThen(runChecks(workspace, [device])),
            Effect.onExit((exit) =>
              (job.recorded
                ? Effect.void
                : recordBuild(
                    workspace,
                    device,
                    job,
                    job.cancelled || Exit.hasInterrupts(exit) ? "cancelled" : "crashed",
                  )
              ).pipe(Effect.andThen(removeJob(workspace, device.id)), Effect.andThen(startBuilds)),
            ),
            Effect.ignoreCause(),
            // Started at once: a fiber interrupted before it runs would skip the cleanup above.
            Effect.forkIn(jobScope, { startImmediately: true }),
          );
        job.fiber = fiber;
        // Cancelled between being picked and getting its fiber.
        if (job.cancelled) yield* Fiber.interrupt(fiber).pipe(Effect.forkIn(jobScope));
      }
    }),
  );

  const selectDevices = (workspace: Workspace, selection: BatchDeviceSelection) => {
    const devices = workspace.catalog.devices;
    switch (selection.kind) {
      case "all":
        return { devices, missing: [] };
      case "stale":
        return {
          devices: devices.filter((device) => {
            const build = workspace.records.get(device.id)?.build;
            return (
              build === undefined ||
              build.status === "cancelled" ||
              build.fingerprint !== device.fingerprint
            );
          }),
          missing: [],
        };
      case "devices": {
        const byId = new Map(devices.map((device) => [device.id, device]));
        const wanted = [...new Set(selection.deviceIds)];
        return {
          devices: wanted.flatMap((id) => byId.get(id) ?? []),
          missing: wanted.filter((id) => !byId.has(id)),
        };
      }
    }
  };

  type Skipped = BatchCommandResult["skipped"][number];
  const result = (
    affected: number,
    skipped: ReadonlyArray<Skipped>,
    created?: ReadonlyArray<string>,
  ): BatchCommandResult => ({
    affected,
    skipped: skipped.slice(0, MAX_SKIPPED_REPORTED),
    ...(created === undefined ? {} : { created }),
  });
  const notFound = (ids: ReadonlyArray<string>): Skipped[] =>
    ids.map((deviceId) => ({ deviceId, reason: "No such device in this project." }));

  const isBuildCurrent = (workspace: Workspace, device: DeviceCatalog.CatalogDevice) => {
    const build = workspace.records.get(device.id)?.build;
    return (
      build !== undefined &&
      build.status !== "cancelled" &&
      build.fingerprint === device.fingerprint
    );
  };

  const queueBuilds = Effect.fn("Batch.queueBuilds")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "build" }>,
  ) {
    const selected = selectDevices(workspace, command.devices);
    const skipped = notFound(selected.missing);
    let affected = 0;
    for (const device of selected.devices) {
      if (workspace.jobs.has(device.id)) {
        skipped.push({ deviceId: device.id, reason: "Already building." });
        continue;
      }
      if (device.placeholder) {
        skipped.push({
          deviceId: device.id,
          reason: "Not designed yet: there is no board to build.",
        });
        continue;
      }
      if (isBuildCurrent(workspace, device) && command.force !== true) {
        skipped.push({ deviceId: device.id, reason: "Up to date." });
        continue;
      }
      jobSequence += 1;
      workspace.jobs.set(device.id, {
        status: "queued",
        sequence: jobSequence,
        startedAt: null,
        fiber: null,
        cancelled: false,
        recorded: false,
        alone: device.kind === "panel",
        done: yield* Deferred.make<void>(),
      });
      affected += 1;
    }
    if (affected > 0) touch(workspace);
    yield* startBuilds;
    return result(affected, skipped);
  });

  const cancelBuilds = Effect.fn("Batch.cancelBuilds")(function* (
    workspace: Workspace,
    selection: BatchDeviceSelection,
  ) {
    const selected =
      selection.kind === "devices"
        ? selectDevices(workspace, selection)
        : { devices: workspace.catalog.devices, missing: [] };
    let affected = 0;
    const running: Array<Fiber.Fiber<unknown>> = [];
    for (const device of selected.devices) {
      const job = workspace.jobs.get(device.id);
      if (job === undefined) continue;
      affected += 1;
      job.cancelled = true;
      if (job.status === "queued") yield* removeJob(workspace, device.id);
      else if (job.fiber !== null) running.push(job.fiber);
    }
    if (affected > 0) touch(workspace);
    // Waits for each build's process to stop and its record to be written.
    yield* Effect.forEach(running, (fiber) => Fiber.interrupt(fiber), {
      concurrency: "unbounded",
      discard: true,
    });
    yield* startBuilds;
    return result(affected, notFound(selected.missing));
  });

  const createDevices = Effect.fn("Batch.createDevices")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "createDevices" }>,
  ) {
    const skipped: Skipped[] = [];
    const created: string[] = [];
    const seen = new Set<string>();
    const failed = ioFailed("The device's files could not be written.");
    for (const device of command.devices) {
      const paths = newDevicePaths(device.slug);
      const taken =
        seen.has(device.slug) ||
        (yield* fileSystem
          .exists(path.join(workspace.root, paths.directory))
          .pipe(Effect.mapError(failed)));
      if (taken) {
        skipped.push({ deviceId: paths.entry, reason: "A device with this name already exists." });
        continue;
      }
      seen.add(device.slug);
      const title = device.title?.trim() || device.slug;
      yield* Effect.all([
        writeText(
          path.join(workspace.root, paths.metadata),
          formatJsonFile({
            title,
            ...(device.description?.trim() ? { description: device.description.trim() } : {}),
            ...(device.tags && device.tags.length > 0 ? { tags: device.tags } : {}),
            ...(device.quantity === undefined ? {} : { quantity: device.quantity }),
          }),
        ),
        device.brief?.trim()
          ? writeText(path.join(workspace.root, paths.brief), `${device.brief.trim()}\n`)
          : Effect.void,
        writeText(path.join(workspace.root, paths.entry), placeholderBoard(device.slug, title)),
      ]).pipe(Effect.mapError(failed));
      created.push(paths.entry);
    }
    if (created.length > 0) yield* scan(workspace, true);
    return result(created.length, skipped, created);
  });

  const updateDevice = Effect.fn("Batch.updateDevice")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "updateDevice" }>,
  ) {
    const device = findDevice(workspace, command.deviceId);
    if (device === undefined) return result(0, notFound([command.deviceId]));
    const metadataPath = path.join(workspace.root, device.metadataPath);
    yield* writeText(
      metadataPath,
      patchJsonObjectFile(yield* readText(metadataPath), {
        title: command.title?.trim(),
        description: command.description?.trim(),
        tags: command.tags,
        quantity: command.quantity,
      }),
    ).pipe(Effect.mapError(ioFailed("The device's details could not be saved.")));
    yield* scan(workspace, true);
    return result(1, []);
  });

  const setTiers = Effect.fn("Batch.setTiers")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "setTiers" }>,
  ) {
    const ids = command.tiers.map((tier) => tier.id);
    if (new Set(ids).size !== ids.length) {
      return yield* new BatchError({
        reason: "invalid_request",
        message: "Each tier needs an id of its own.",
      });
    }
    const manifestPath = path.join(workspace.root, BATCH_MANIFEST_FILE);
    yield* writeText(
      manifestPath,
      patchJsonObjectFile(yield* readText(manifestPath), { tiers: command.tiers }),
    ).pipe(Effect.mapError(ioFailed("The project's tiers could not be saved.")));
    yield* scan(workspace, true);
    return result(command.tiers.length, []);
  });

  const builtDevices = (workspace: Workspace) =>
    workspace.catalog.devices.filter((device) => device.kind === "device");

  const noSuchRule = (id: string) =>
    new BatchError({ reason: "not_found", message: `This project has no rule named ${id}.` });

  const saveRule = Effect.fn("Batch.saveRule")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "saveRule" }>,
  ) {
    const files = ruleFilePaths(command.id);
    const isNew = !workspace.rules.some(({ rule }) => rule.id === command.id);
    if (isNew && workspace.rules.length >= MAX_RULES) {
      return yield* new BatchError({
        reason: "conflict",
        message: `A project holds at most ${MAX_RULES} rules.`,
      });
    }
    const definitionPath = path.join(workspace.root, files.definition);
    const checkPath = path.join(workspace.root, files.check);
    yield* Effect.all([
      writeText(
        definitionPath,
        patchJsonObjectFile(yield* readText(definitionPath), {
          title: command.title.trim(),
          scope: command.scope,
        }),
      ),
      writeText(path.join(workspace.root, files.requirement), `${command.requirement.trim()}\n`),
      command.check === undefined
        ? Effect.void
        : command.check === null
          ? fileSystem.remove(checkPath, { force: true })
          : writeText(checkPath, command.check.trim() === "" ? CHECK_TEMPLATE : command.check),
    ]).pipe(Effect.mapError(ioFailed("The rule could not be saved.")));
    yield* scan(workspace, true);
    yield* runChecks(workspace, builtDevices(workspace), { ruleIds: [command.id] });
    return result(1, []);
  });

  const deleteRule = Effect.fn("Batch.deleteRule")(function* (workspace: Workspace, id: string) {
    if (!workspace.rules.some(({ rule }) => rule.id === id)) return yield* noSuchRule(id);
    yield* fileSystem
      .remove(path.join(workspace.root, ruleFilePaths(id).directory), {
        recursive: true,
        force: true,
      })
      .pipe(Effect.mapError(ioFailed("The rule could not be deleted.")));
    workspace.checkFailures.delete(id);
    yield* scan(workspace, true);
    return result(1, []);
  });

  const waiveRule = Effect.fn("Batch.waiveRule")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "waiveRule" }>,
  ) {
    const loaded = workspace.rules.find(({ rule }) => rule.id === command.id);
    if (loaded === undefined) return yield* noSuchRule(command.id);
    if (findDevice(workspace, command.deviceId) === undefined) {
      return result(0, notFound([command.deviceId]));
    }
    const others = loaded.rule.waivers.filter((waiver) => waiver.deviceId !== command.deviceId);
    const reason = command.reason?.trim() ?? "";
    const definitionPath = path.join(workspace.root, ruleFilePaths(command.id).definition);
    yield* writeText(
      definitionPath,
      patchJsonObjectFile(yield* readText(definitionPath), {
        waivers: reason === "" ? others : [...others, { deviceId: command.deviceId, reason }],
      }),
    ).pipe(Effect.mapError(ioFailed("The rule could not be saved.")));
    yield* scan(workspace, true);
    return result(1, []);
  });

  const checkRules = Effect.fn("Batch.checkRules")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "checkRules" }>,
  ) {
    const selected = selectDevices(workspace, command.devices);
    const devices = selected.devices.filter((device) => device.kind === "device");
    const skipped = notFound(selected.missing);
    for (const device of devices) {
      if (workspace.records.get(device.id)?.build?.outputWrittenAt == null) {
        skipped.push({
          deviceId: device.id,
          reason: "Not built yet, so there is nothing to check.",
        });
      }
    }
    const checked = yield* runChecks(workspace, devices, {
      ruleIds: command.ruleIds,
      force: true,
    });
    return result(checked, skipped);
  });

  const releaseAgentWaiters = (workspace: Workspace) =>
    Effect.suspend(() => {
      if (workspace.agentJobs.size > 0) return Effect.void;
      const waiters = workspace.agentIdleWaiters;
      workspace.agentIdleWaiters = [];
      return release(waiters);
    });

  /** Whether a device is now what its agent was asked to make it, and if not, what is wrong. */
  const verdictOn = (workspace: Workspace, device: DeviceCatalog.CatalogDevice) => {
    if (device.placeholder) {
      return {
        passed: false,
        short: "The board file is still the placeholder.",
        feedback: "The board file is still the placeholder. Replace it with the real board.",
      };
    }
    const record = workspace.records.get(device.id);
    const build = record?.build;
    if (build === undefined || !isBuildCurrent(workspace, device)) {
      return { passed: false, short: "It could not be built.", feedback: "It could not be built." };
    }
    const titles = new Map(workspace.rules.map(({ rule }) => [rule.id, rule.title]));
    const unmet = describeRules(workspace, device, record)
      .filter((rule) => rule.outcome === "fail")
      .map((rule) => ({ title: titles.get(rule.ruleId) ?? rule.ruleId, detail: rule.detail }));
    if (build.status === "passed" && unmet.length === 0) {
      return { passed: true, short: "", feedback: "" };
    }
    const errors = `${build.errorCount} build ${build.errorCount === 1 ? "error" : "errors"}`;
    return {
      passed: false,
      short:
        build.status === "passed"
          ? `Rule not met: ${unmet.map((rule) => rule.title).join(", ")}`
          : (build.failure ??
            (build.problems[0] ? `${errors}: ${build.problems[0].message}` : errors)),
      feedback: failureFeedback({
        problems: build.problems,
        errorCount: build.errorCount,
        failure: build.failure,
        ruleFailures: unmet,
        errorsFile: `${device.outputDirectory}/errors.json`,
      }),
    };
  };

  const finishAgentJob = Effect.fn("Batch.finishAgentJob")(function* (
    workspace: Workspace,
    job: AgentJob,
    outcome: SettledJob["outcome"],
    summary: string | null,
  ) {
    if (workspace.agentJobs.get(job.deviceId) !== job) return;
    workspace.agentJobs.delete(job.deviceId);
    if (job.threadId !== null) yield* agents.release({ threadId: job.threadId });
    const now = yield* Clock.currentTimeMillis;
    // A turn cut short by a stop, or by the device's file going, never got its own ending.
    endStep(job, now, outcome === "done" ? "passed" : outcome, null);
    if (workspace.agentJobs.size === 0 && workspace.agentRun?.id === job.runId) {
      workspace.agentRun.finishedAt = now;
    }
    const described = agentRecordOf(job);
    const note = summary === null ? null : clampText(summary, 400);
    workspace.records.set(job.deviceId, {
      ...workspace.records.get(job.deviceId),
      agent: { ...described, status: outcome, finishedAt: toIso(now), summary: note },
    });
    touch(workspace, { save: true });
    const { dispatch } = job;
    dispatch.settled.push({
      deviceId: job.deviceId,
      name: findDevice(workspace, job.deviceId)?.name ?? job.deviceId,
      outcome,
      tierLabel: described.tierLabel,
      attempts: job.attempts,
      summary: outcome === "done" ? null : note,
    });
    dispatch.remaining -= 1;
    if (dispatch.remaining === 0 && dispatch.report) {
      yield* agents.notifyChat({ chat: dispatch.chat, ...settledReport(dispatch.settled) });
    }
    yield* releaseAgentWaiters(workspace);
  });

  const setStep = (job: AgentJob, change: Partial<BatchAgentStep>) => {
    const index = job.steps.length - 1;
    const step = job.steps[index];
    if (step !== undefined) job.steps[index] = { ...step, ...change };
  };

  /** Ends the turn going on, if one is. A step that already ended keeps what it ended as. */
  const endStep = (
    job: AgentJob,
    now: number,
    outcome: "passed" | "failed" | "stopped",
    problem: string | null,
  ) => {
    const index = job.steps.length - 1;
    const step = job.steps[index];
    if (step === undefined || step.finishedAt !== null) return;
    job.steps[index] = {
      ...step,
      finishedAt: toIso(now),
      outcome,
      problem: problem === null ? null : clampText(problem, 400),
    };
  };

  /** Builds the device if its sources moved on, and waits until its record says how it went. */
  const buildForAgent = Effect.fn("Batch.buildForAgent")(function* (
    workspace: Workspace,
    deviceId: string,
  ) {
    // A build that began before the agent's last edit ends stale, so it is built once more.
    for (let round = 0; round < 3; round += 1) {
      yield* scan(workspace, true);
      const device = findDevice(workspace, deviceId);
      if (device === undefined || device.placeholder) return device;
      const running = workspace.jobs.get(deviceId);
      if (running === undefined && isBuildCurrent(workspace, device)) return device;
      if (running === undefined) {
        yield* queueBuilds(workspace, {
          kind: "build",
          devices: { kind: "devices", deviceIds: [deviceId] },
          force: true,
        });
      }
      const job = workspace.jobs.get(deviceId);
      if (job !== undefined) yield* Deferred.await(job.done);
    }
    return findDevice(workspace, deviceId);
  });

  /** What the last build and checks already say is wrong, so the first turn need not find it. */
  const knownProblems = (workspace: Workspace, job: AgentJob): string | null => {
    const device = findDevice(workspace, job.deviceId);
    if (device === undefined || device.placeholder || !isBuildCurrent(workspace, device)) {
      return null;
    }
    const { feedback } = verdictOn(workspace, device);
    return feedback === "" ? null : feedback;
  };

  const runAgentJob = Effect.fn("Batch.runAgentJob")(function* (
    workspace: Workspace,
    job: AgentJob,
  ) {
    const { chat } = job.dispatch;
    let feedback = knownProblems(workspace, job);
    for (;;) {
      const device = findDevice(workspace, job.deviceId);
      const tier = job.ladder[job.tierIndex];
      if (device === undefined || tier === undefined) {
        return yield* finishAgentJob(workspace, job, "failed", "Its board file is gone.");
      }
      const fresh = job.threadId === null || job.threadTierIndex !== job.tierIndex;
      const prompt = devicePrompt({
        device: {
          id: device.id,
          name: device.name,
          description: device.description,
          briefPath: device.hasBrief ? device.briefPath : null,
        },
        goal: job.goal,
        feedback,
        fresh,
        rules: workspace.rules
          .filter(
            ({ rule }) =>
              ruleAppliesTo(rule.scope, device) &&
              waiverReason(rule, device.id) === null &&
              rule.requirement !== "" &&
              !(job.goal.kind === "rule" && job.goal.title === rule.title),
          )
          .map(({ rule }) => ({ title: rule.title, requirement: rule.requirement })),
      });
      job.status = "working";
      job.attempts += 1;
      job.attemptsAtTier += 1;
      job.steps.push({
        tierId: tier.id,
        tierLabel: tier.label,
        threadId: fresh ? null : job.threadId,
        startedAt: toIso(yield* Clock.currentTimeMillis),
        finishedAt: null,
        outcome: "working",
        problem: null,
      });
      touch(workspace);

      const started = yield* (
        fresh || job.threadId === null
          ? agents.start({
              chat,
              title: `${device.name} · ${tier.label}`,
              prompt,
              modelSelection: tier.modelSelection,
            })
          : agents.followUp({
              chat,
              threadId: job.threadId,
              prompt,
              modelSelection: tier.modelSelection,
            })
      ).pipe(Effect.result);

      let verdict: ReturnType<typeof verdictOn>;
      if (started._tag === "Failure") {
        // A tier whose agent cannot start is not tried again: the next one up may be reachable.
        job.attemptsAtTier = tier.maxAttempts;
        verdict = { passed: false, short: started.failure.message, feedback: feedback ?? "" };
      } else {
        job.threadId = started.success.threadId;
        job.threadTierIndex = job.tierIndex;
        job.turn = started.success;
        job.activity = null;
        setStep(job, { threadId: job.threadId });
        touch(workspace);
        const turn = yield* agents.awaitTurn({
          chat,
          turn: started.success,
          timeout: Duration.minutes(agentTimeoutMinutesOf(workspace.manifest)),
        });
        job.turn = null;
        if (job.stopped || turn.status === "stopped") {
          return yield* finishAgentJob(workspace, job, "stopped", null);
        }
        job.status = "checking";
        setStep(job, { outcome: "checking" });
        touch(workspace);
        const built = yield* buildForAgent(workspace, job.deviceId);
        if (built === undefined) {
          return yield* finishAgentJob(workspace, job, "failed", "Its board file is gone.");
        }
        verdict = verdictOn(workspace, built);
        if (verdict.passed) return yield* finishAgentJob(workspace, job, "done", turn.summary);
        if (turn.status !== "completed" && turn.summary !== null) {
          verdict = { ...verdict, short: `${turn.summary} ${verdict.short}` };
        }
      }

      endStep(job, yield* Clock.currentTimeMillis, "failed", verdict.short);
      feedback = verdict.feedback === "" ? null : verdict.feedback;
      const step = stepAfterFailure(job.ladder, job);
      if (step.kind === "give-up") {
        return yield* finishAgentJob(workspace, job, "failed", verdict.short);
      }
      if (step.kind === "escalate") {
        // The next tier works in a thread of its own, so this one's agent is not needed again.
        if (job.threadId !== null) yield* agents.release({ threadId: job.threadId });
        job.tierIndex = step.tierIndex;
        job.attemptsAtTier = 0;
      }
    }
  });

  /** Starts waiting device agents, oldest first, up to the project's limit. */
  const startAgents: (workspace: Workspace) => Effect.Effect<void> = Effect.fn("Batch.startAgents")(
    function* (workspace) {
      for (;;) {
        const jobs = [...workspace.agentJobs.values()];
        const active = jobs.filter((job) => job.status !== "queued").length;
        if (active >= agentConcurrencyOf(workspace.manifest)) return;
        const next = jobs
          .filter((job) => job.status === "queued" && job.fiber === null && !job.stopped)
          .toSorted((left, right) => left.sequence - right.sequence)[0];
        if (next === undefined) return;
        next.status = "working";
        touch(workspace);
        next.fiber = yield* runAgentJob(workspace, next).pipe(
          Effect.onExit((exit) =>
            (Exit.isSuccess(exit)
              ? Effect.void
              : finishAgentJob(
                  workspace,
                  next,
                  next.stopped || Exit.hasInterrupts(exit) ? "stopped" : "failed",
                  next.stopped || Exit.hasInterrupts(exit) ? null : "It stopped unexpectedly.",
                )
            ).pipe(Effect.andThen(Effect.suspend(() => startAgents(workspace)))),
          ),
          Effect.ignoreCause({ log: true }),
          // Started at once: a fiber interrupted before it runs would skip the cleanup above.
          Effect.forkIn(jobScope, { startImmediately: true }),
        );
      }
    },
  );

  const dispatchAgents = Effect.fn("Batch.dispatchAgents")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "dispatch" }>,
  ) {
    const chat = yield* agents.describeChat(command.threadId);
    if (chat === null) {
      return yield* new BatchError({
        reason: "not_found",
        message: "The chat this work is for is gone, so its devices have no one to work for.",
      });
    }
    const loadedRule =
      command.ruleId === undefined
        ? undefined
        : workspace.rules.find(({ rule }) => rule.id === command.ruleId);
    if (command.ruleId !== undefined && loadedRule === undefined) {
      return yield* noSuchRule(command.ruleId);
    }
    const ladder = ladderFrom({
      tiers: workspace.manifest.tiers ?? [],
      startTierId: command.tierId,
      chatModel: chat.modelSelection,
    });
    if (ladder === null) {
      return yield* new BatchError({
        reason: "not_found",
        message: `This project has no tier named ${command.tierId}.`,
      });
    }
    const instructions = command.instructions?.trim() ?? "";
    const selected = selectDevices(workspace, command.devices);
    const skipped = notFound(selected.missing);
    const queuedAt = yield* Clock.currentTimeMillis;
    // Work sent while agents are busy joins what they are on; the first after a lull begins anew.
    let run = workspace.agentJobs.size > 0 ? workspace.agentRun : null;
    const dispatch: AgentDispatch = {
      chat,
      report: command.report === true,
      remaining: 0,
      settled: [],
    };
    for (const device of selected.devices) {
      const skip = (reason: string) => skipped.push({ deviceId: device.id, reason });
      if (device.kind !== "device") {
        skip("Panels are laid out from devices, not worked on by agents.");
        continue;
      }
      if (workspace.agentJobs.has(device.id)) {
        skip("An agent is already working on it.");
        continue;
      }
      const record = workspace.records.get(device.id);
      let goal: AgentGoal;
      if (loadedRule !== undefined) {
        const { rule } = loadedRule;
        if (!ruleAppliesTo(rule.scope, device)) {
          skip("The rule does not apply to it.");
          continue;
        }
        if (waiverReason(rule, device.id) !== null) {
          skip("The rule is waived for it.");
          continue;
        }
        const met = describeRules(workspace, device, record).some(
          (found) => found.ruleId === rule.id && found.outcome === "pass",
        );
        if (met && instructions === "") {
          skip("It already meets the rule.");
          continue;
        }
        goal = {
          kind: "rule",
          title: rule.title,
          requirement:
            instructions === "" ? rule.requirement : `${rule.requirement}\n\n${instructions}`,
        };
      } else if (instructions !== "") {
        goal = { kind: "instructions", text: instructions };
      } else if (device.placeholder) {
        goal = { kind: "design" };
      } else if (isBuildCurrent(workspace, device) && verdictOn(workspace, device).passed) {
        skip("It builds cleanly and nothing else was asked of it.");
        continue;
      } else {
        goal = { kind: "fix" };
      }
      jobSequence += 1;
      if (run === null) {
        runSequence += 1;
        run = { id: `run-${runSequence}`, startedAt: queuedAt, finishedAt: null };
        workspace.agentRun = run;
      }
      const job: AgentJob = {
        deviceId: device.id,
        sequence: jobSequence,
        runId: run.id,
        steps: [],
        dispatch,
        goal,
        ladder,
        queuedAt,
        status: "queued",
        tierIndex: 0,
        attemptsAtTier: 0,
        attempts: 0,
        threadId: null,
        threadTierIndex: null,
        turn: null,
        activity: null,
        fiber: null,
        stopped: false,
      };
      workspace.agentJobs.set(device.id, job);
      dispatch.remaining += 1;
      // What the record says if the app closes before the work ends.
      workspace.records.set(device.id, {
        ...record,
        agent: {
          ...agentRecordOf(job),
          status: "stopped",
          finishedAt: toIso(queuedAt),
          summary: CUT_SHORT,
        },
      });
    }
    if (dispatch.remaining > 0) touch(workspace, { save: true });
    const affected = dispatch.remaining;
    yield* startAgents(workspace);
    return result(affected, skipped);
  });

  const stopAgents = Effect.fn("Batch.stopAgents")(function* (
    workspace: Workspace,
    selection: BatchDeviceSelection,
  ) {
    const selected =
      selection.kind === "devices"
        ? selectDevices(workspace, selection)
        : { devices: workspace.catalog.devices, missing: [] };
    const stopping = selected.devices.flatMap((device) => workspace.agentJobs.get(device.id) ?? []);
    for (const job of stopping) job.stopped = true;
    yield* Effect.forEach(
      stopping,
      Effect.fnUntraced(function* (job) {
        if (job.threadId !== null && job.status === "working") {
          yield* agents.stop({ chat: job.dispatch.chat, threadId: job.threadId });
        }
        if (job.fiber !== null) yield* Fiber.interrupt(job.fiber);
        // A job that never got to run has nothing else to end it.
        yield* finishAgentJob(workspace, job, "stopped", null);
      }),
      { concurrency: 8, discard: true },
    );
    yield* startAgents(workspace);
    return result(stopping.length, notFound(selected.missing));
  });

  const savePanel = Effect.fn("Batch.savePanel")(function* (
    workspace: Workspace,
    command: Extract<BatchCommand, { kind: "savePanel" }>,
  ) {
    const options = {
      maxWidthMm: command.maxWidthMm ?? DEFAULT_PANEL_OPTIONS.maxWidthMm,
      maxHeightMm: command.maxHeightMm ?? DEFAULT_PANEL_OPTIONS.maxHeightMm,
      gapMm: command.gapMm ?? DEFAULT_PANEL_OPTIONS.gapMm,
      edgeMm: command.edgeMm ?? DEFAULT_PANEL_OPTIONS.edgeMm,
    };
    const method = command.method ?? DEFAULT_PANEL_OPTIONS.method;
    const skipped: Skipped[] = [];
    const boards: PanelBoard[] = [];
    const names = new Map<string, string>();
    for (const item of command.items) {
      const device = findDevice(workspace, item.deviceId);
      const board = workspace.records.get(item.deviceId)?.build?.board ?? null;
      const skip = (reason: string) => skipped.push({ deviceId: item.deviceId, reason });
      if (device === undefined) skip("No such device in this project.");
      else if (device.kind !== "device") skip("A panel cannot go on a panel.");
      else if (device.placeholder) skip("Not designed yet.");
      else if (!device.hasDefaultExport) skip("Its board file has no default export to place.");
      else if (board === null) skip("Build it first: its size is not known yet.");
      else {
        names.set(device.id, device.name);
        for (let copy = 0; copy < item.count; copy += 1) {
          boards.push({ deviceId: device.id, widthMm: board.widthMm, heightMm: board.heightMm });
        }
      }
    }
    if (boards.length > BATCH_MAX_PANEL_BOARDS) {
      return yield* new BatchError({
        reason: "invalid_request",
        message: `A panel request holds at most ${BATCH_MAX_PANEL_BOARDS} boards. This one has ${boards.length}.`,
      });
    }
    const layout = layOutPanels(boards, options);
    for (const deviceId of layout.tooLarge) {
      skipped.push({ deviceId, reason: "Larger than the panel." });
    }
    if (layout.sheets.length === 0) return result(0, skipped, []);

    const files = panelFiles(command.slug, layout.sheets.length);
    const failed = ioFailed("The panel could not be written.");
    // Only a file this app laid out is replaced; a board someone wrote under the name is kept.
    for (const file of files) {
      const existing = yield* readText(path.join(workspace.root, file));
      if (existing !== null && !existing.startsWith(PANEL_MARKER)) {
        return yield* new BatchError({
          reason: "conflict",
          message: `${file} already exists and was not laid out here. Pick another name.`,
        });
      }
    }
    const title = command.title?.trim() || command.slug;
    yield* Effect.forEach(
      layout.sheets,
      (sheet, index) => {
        const file = files[index] ?? "";
        const sheetTitle =
          layout.sheets.length === 1 ? title : `${title} ${index + 1}/${layout.sheets.length}`;
        return Effect.all([
          writeText(
            path.join(workspace.root, file),
            panelSource({ panelFile: file, title: sheetTitle, sheet, method, deviceNames: names }),
          ),
          writeText(
            path.join(workspace.root, panelMetadataFile(file)),
            formatJsonFile({
              title: sheetTitle,
              panel: {
                items: panelItems(sheet),
                boardCount: sheet.boards.length,
                widthMm: sheet.widthMm,
                heightMm: sheet.heightMm,
              },
            }),
          ),
        ]);
      },
      { discard: true },
    ).pipe(Effect.mapError(failed));
    // A panel saved again with fewer boards leaves no sheet from the last time behind.
    const stale = workspace.catalog.devices
      .map((device) => device.id)
      .filter(
        (id) =>
          !files.includes(id) &&
          new RegExp(`^panels/${command.slug}-\\d+\\.circuit\\.tsx$`).test(id),
      );
    yield* Effect.forEach(
      stale,
      Effect.fnUntraced(function* (file) {
        const existing = yield* readText(path.join(workspace.root, file));
        if (existing === null || !existing.startsWith(PANEL_MARKER)) return;
        yield* fileSystem.remove(path.join(workspace.root, file), { force: true });
        yield* fileSystem.remove(path.join(workspace.root, panelMetadataFile(file)), {
          force: true,
        });
      }),
      { discard: true },
    ).pipe(Effect.mapError(failed));

    yield* scan(workspace, true);
    yield* queueBuilds(workspace, {
      kind: "build",
      devices: { kind: "devices", deviceIds: files },
      force: true,
    });
    return result(boards.length - layout.tooLarge.length, skipped, files);
  });

  /**
   * A project is a batch project while it has the batch file, so it is one for everybody who has
   * the folder. Leaving stops the work in flight and keeps every device, rule and panel file.
   */
  const setEnabled = Effect.fn("Batch.setEnabled")(function* (
    workspace: Workspace,
    enabled: boolean,
  ) {
    if (enabled === workspace.enabled) return result(0, []);
    const manifestPath = path.join(workspace.root, BATCH_MANIFEST_FILE);
    if (enabled) {
      yield* writeText(manifestPath, formatJsonFile({})).pipe(
        Effect.mapError(ioFailed("The project could not be made a batch project.")),
      );
    } else {
      yield* stopAgents(workspace, { kind: "all" });
      yield* cancelBuilds(workspace, { kind: "all" });
      yield* fileSystem
        .remove(manifestPath, { force: true })
        .pipe(Effect.mapError(ioFailed("The project's batch file could not be removed.")));
    }
    yield* scan(workspace, true);
    return result(1, []);
  });

  const notBatchProject = () =>
    new BatchError({
      reason: "not_batch_project",
      message:
        "This is not a batch project. The Devices tab can make it one, which lets one chat work on many devices.",
    });

  const isBatchProject: Batch["Service"]["isBatchProject"] = Effect.fn("Batch.isBatchProject")(
    function* (cwd) {
      return yield* fileSystem.exists(path.join(cwd, BATCH_MANIFEST_FILE));
    },
    Effect.orElseSucceed(() => false),
  );

  const command: Batch["Service"]["command"] = Effect.fn("Batch.command")(function* (input) {
    const workspace = yield* openWorkspace(input.cwd);
    yield* scan(workspace, false);
    const request = input.command;
    if (request.kind === "setEnabled") return yield* setEnabled(workspace, request.enabled);
    if (!workspace.enabled) return yield* notBatchProject();
    switch (request.kind) {
      case "build":
        return yield* queueBuilds(workspace, request);
      case "cancelBuilds":
        return yield* cancelBuilds(workspace, request.devices);
      case "createDevices":
        return yield* createDevices(workspace, request);
      case "updateDevice":
        return yield* updateDevice(workspace, request);
      case "setTiers":
        return yield* setTiers(workspace, request);
      case "saveRule":
        return yield* saveRule(workspace, request);
      case "deleteRule":
        return yield* deleteRule(workspace, request.id);
      case "waiveRule":
        return yield* waiveRule(workspace, request);
      case "checkRules":
        return yield* checkRules(workspace, request);
      case "dispatch":
        return yield* dispatchAgents(workspace, request);
      case "stopAgents":
        return yield* stopAgents(workspace, request.devices);
      case "savePanel":
        return yield* savePanel(workspace, request);
    }
  });

  const awaitBuilds: Batch["Service"]["awaitBuilds"] = Effect.fn("Batch.awaitBuilds")(
    function* (cwd) {
      const workspace = yield* openWorkspace(cwd);
      if (workspace.jobs.size === 0) return;
      const idle = yield* Deferred.make<void>();
      workspace.idleWaiters.push(idle);
      yield* Deferred.await(idle);
    },
  );

  const awaitAgents: Batch["Service"]["awaitAgents"] = Effect.fn("Batch.awaitAgents")(
    function* (cwd) {
      const workspace = yield* openWorkspace(cwd);
      if (workspace.agentJobs.size === 0) return;
      const idle = yield* Deferred.make<void>();
      workspace.agentIdleWaiters.push(idle);
      yield* Deferred.await(idle);
    },
  );

  const buildAndWait: Batch["Service"]["buildAndWait"] = Effect.fn("Batch.buildAndWait")(
    function* (input) {
      const workspace = yield* openWorkspace(input.cwd);
      yield* scan(workspace, true);
      if (!workspace.enabled) return yield* notBatchProject();
      const queued = yield* queueBuilds(workspace, {
        kind: "build",
        devices: input.devices,
        force: input.force,
      });
      const selected = selectDevices(workspace, input.devices).devices;
      yield* Effect.forEach(
        selected.flatMap((device) => workspace.jobs.get(device.id)?.done ?? []),
        (done) => Deferred.await(done),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.timeoutOption(input.timeout));
      return {
        result: queued,
        snapshot: describe(workspace),
        unfinished: selected.filter((device) => workspace.jobs.has(device.id)).length,
      };
    },
  );

  return Batch.of({
    snapshot,
    command,
    isBatchProject,
    awaitBuilds,
    awaitAgents,
    buildAndWait,
  });
});

const layer = Layer.effect(Batch, make);

/** The parts only this feature uses, apart from the threads its agents run in. */
export const layerWithoutAgents = layer.pipe(
  Layer.provide(DeviceCatalog.layer),
  Layer.provide(DeviceBuilder.layer.pipe(Layer.provide(ProcessRunner.layer))),
  Layer.provide(RuleChecker.layer.pipe(Layer.provide(ProcessRunner.layer))),
  Layer.provide(WorkspacePaths.layer),
);

/** The service as the server runs it, so the server adds one layer for the feature. */
export const layerLive = layerWithoutAgents.pipe(Layer.provide(DeviceAgents.layer));
