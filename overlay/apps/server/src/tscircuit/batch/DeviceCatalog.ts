/**
 * tscircuit batch: finds the devices in a project folder. A device is a board file; what the
 * project says about it (title, tags, quantity, brief) sits in small files beside it.
 */
import { BATCH_MAX_DEVICES, type BatchDeviceKind, BatchPanelContents } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  boardFileStem,
  buildOutputDirectory,
  deviceSidecarPaths,
  importCandidates,
  isBoardFile,
  isPanelFile,
  projectDirectoryCandidates,
  relativeImports,
  shouldWalkDirectory,
} from "./deviceFiles.ts";

/**
 * The first line of a board file the app wrote for a device nobody has designed yet. A device
 * with it is planned, not built: there is a brief to work from and no board worth building.
 */
export const PLACEHOLDER_MARKER = "// tscircuit batch: placeholder";

const MAX_DEPTH = 8;
const MAX_DIRECTORIES = 4_000;
const MAX_SOURCES_PER_DEVICE = 400;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const READ_CONCURRENCY = 16;

export interface CatalogDevice {
  /** The board file, relative to the project folder. */
  readonly id: string;
  readonly name: string;
  readonly kind: BatchDeviceKind;
  readonly description: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly quantity: number | null;
  readonly hasBrief: boolean;
  /** True while the board file is still the placeholder the app wrote for it. */
  readonly placeholder: boolean;
  /** Changes when the board file or any project file it imports does. */
  readonly fingerprint: string;
  /** When the newest of those files was written, in milliseconds. */
  readonly sourcesModifiedAt: number;
  /** The folder `tsci build` treats as this board's project, relative to the project folder. */
  readonly projectDirectory: string;
  /** Where its build output goes, relative to the project folder. */
  readonly outputDirectory: string;
  /** Where its title, tags and quantity are kept. */
  readonly metadataPath: string;
  readonly briefPath: string;
  /** True when the board file has a default export, which is what a panel imports. */
  readonly hasDefaultExport: boolean;
  /** For a panel laid out by the app: the boards on it. */
  readonly panel: BatchPanelContents | null;
}

export interface CatalogScan {
  readonly devices: ReadonlyArray<CatalogDevice>;
  /** True when the project holds more than was looked at. */
  readonly truncated: boolean;
}

export const DeviceMetadata = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  quantity: Schema.optional(Schema.Number),
  panel: Schema.optional(BatchPanelContents),
});
export type DeviceMetadata = typeof DeviceMetadata.Type;

const decodeMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceMetadata));

export class DeviceCatalog extends Context.Service<
  DeviceCatalog,
  {
    /**
     * `workspaceRoot` is an absolute folder. What cannot be read is left out, so a scan of a
     * folder that is not there finds no devices.
     */
    readonly scan: (workspaceRoot: string) => Effect.Effect<CatalogScan>;
  }
>()("t3/tscircuit/batch/DeviceCatalog") {}

interface SourceFile {
  readonly size: number;
  readonly modifiedAt: number;
  readonly hash: string;
  readonly imports: ReadonlyArray<string>;
  readonly placeholder: boolean;
  readonly hasDefaultExport: boolean;
}

const clampText = (text: string, maxLength: number) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const hashText = (text: string) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(text)).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("hex")),
      Effect.orDie,
    );

  // Keyed by absolute path. A file is read again only when its size or write time changes.
  const sourceCache = new Map<string, SourceFile>();

  const readSource = Effect.fnUntraced(function* (absolutePath: string) {
    const stat = yield* fileSystem.stat(absolutePath).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "File") {
      sourceCache.delete(absolutePath);
      return null;
    }
    const size = Number(stat.value.size);
    const modifiedAt = Option.match(stat.value.mtime, {
      onNone: () => 0,
      onSome: (time) => time.getTime(),
    });
    const cached = sourceCache.get(absolutePath);
    if (cached && cached.size === size && cached.modifiedAt === modifiedAt) return cached;
    if (size > MAX_SOURCE_BYTES) {
      // Too large to be code; its size and write time stand in for its content.
      const large = {
        size,
        modifiedAt,
        hash: `large:${size}:${modifiedAt}`,
        imports: [],
        placeholder: false,
        hasDefaultExport: false,
      };
      sourceCache.set(absolutePath, large);
      return large;
    }
    const content = yield* fileSystem.readFileString(absolutePath).pipe(Effect.option);
    if (Option.isNone(content)) return null;
    const source: SourceFile = {
      size,
      modifiedAt,
      hash: yield* hashText(content.value),
      imports: /\.(?:[cm]?[jt]sx?)$/i.test(absolutePath) ? relativeImports(content.value) : [],
      placeholder: content.value.trimStart().startsWith(PLACEHOLDER_MARKER),
      hasDefaultExport: /\bexport\s+default\b/.test(content.value),
    };
    sourceCache.set(absolutePath, source);
    return source;
  });

  /** The board file and every project file it imports, directly or not. */
  const readSources = Effect.fnUntraced(function* (workspaceRoot: string, entry: string) {
    const sources = new Map<string, SourceFile>();
    let pending = [entry];
    while (pending.length > 0 && sources.size < MAX_SOURCES_PER_DEVICE) {
      const batch = pending.filter((file) => !sources.has(file));
      pending = [];
      const read = yield* Effect.forEach(
        batch,
        (file) => readSource(path.join(workspaceRoot, file)),
        { concurrency: READ_CONCURRENCY },
      );
      const imported: Array<{ readonly from: string; readonly specifier: string }> = [];
      for (const [index, source] of read.entries()) {
        const file = batch[index];
        if (file === undefined || source === null) continue;
        sources.set(file, source);
        for (const specifier of source.imports) imported.push({ from: file, specifier });
      }
      const resolved = yield* Effect.forEach(
        imported,
        Effect.fnUntraced(function* ({ from, specifier }) {
          for (const candidate of importCandidates(from, specifier) ?? []) {
            if (sources.has(candidate)) return null;
            if ((yield* readSource(path.join(workspaceRoot, candidate))) !== null) return candidate;
          }
          return null;
        }),
        { concurrency: READ_CONCURRENCY },
      );
      pending = [...new Set(resolved.filter((file) => file !== null))];
    }
    return sources;
  });

  const fingerprintOf = (sources: ReadonlyMap<string, SourceFile>) =>
    hashText(
      [...sources.keys()]
        .toSorted()
        .map((file) => `${file}\0${sources.get(file)?.hash ?? ""}\0`)
        .join(""),
    ).pipe(Effect.map((hash) => hash.slice(0, 32)));

  const scan: DeviceCatalog["Service"]["scan"] = Effect.fn("DeviceCatalog.scan")(
    function* (workspaceRoot) {
      const boardFiles: string[] = [];
      const boardsPerDirectory = new Map<string, number>();
      const packageDirectories = new Set<string>();
      const files = new Set<string>();
      let truncated = false;
      let walked = 0;
      let directories = [""];

      for (let depth = 0; depth <= MAX_DEPTH && directories.length > 0; depth += 1) {
        if (walked + directories.length > MAX_DIRECTORIES) {
          directories = directories.slice(0, Math.max(0, MAX_DIRECTORIES - walked));
          truncated = true;
        }
        walked += directories.length;
        const listings = yield* Effect.forEach(
          directories,
          (directory) =>
            fileSystem
              .readDirectoryEntries(path.join(workspaceRoot, directory))
              .pipe(Effect.orElseSucceed(() => [])),
          { concurrency: READ_CONCURRENCY },
        );
        const next: string[] = [];
        for (const [index, entries] of listings.entries()) {
          const directory = directories[index] ?? "";
          for (const entry of entries) {
            const relativePath = directory === "" ? entry.name : `${directory}/${entry.name}`;
            if (entry.type === "Directory") {
              if (shouldWalkDirectory(entry.name)) next.push(relativePath);
              continue;
            }
            if (entry.type !== "File") continue;
            files.add(relativePath);
            if (entry.name === "package.json") packageDirectories.add(directory);
            if (!isBoardFile(relativePath)) continue;
            boardFiles.push(relativePath);
            boardsPerDirectory.set(directory, (boardsPerDirectory.get(directory) ?? 0) + 1);
          }
        }
        directories = next;
      }
      if (directories.length > 0) truncated = true;
      boardFiles.sort();
      if (boardFiles.length > BATCH_MAX_DEVICES) {
        boardFiles.length = BATCH_MAX_DEVICES;
        truncated = true;
      }

      const devices = yield* Effect.forEach(
        boardFiles,
        Effect.fnUntraced(function* (entry) {
          const directory = entry.includes("/") ? entry.slice(0, entry.lastIndexOf("/")) : "";
          const sidecars = deviceSidecarPaths(entry, boardsPerDirectory.get(directory) === 1);
          const metadata = files.has(sidecars.metadata)
            ? yield* fileSystem.readFileString(path.join(workspaceRoot, sidecars.metadata)).pipe(
                Effect.map(decodeMetadata),
                Effect.orElseSucceed(() => Option.none<DeviceMetadata>()),
              )
            : Option.none<DeviceMetadata>();
          const sources = yield* readSources(workspaceRoot, entry);
          const projectDirectory =
            projectDirectoryCandidates(entry).find((candidate) =>
              packageDirectories.has(candidate),
            ) ?? "";
          const stated = Option.getOrUndefined(metadata);
          const quantity = stated?.quantity;
          const device: CatalogDevice = {
            id: entry,
            name: clampText(stated?.title?.trim() || boardFileStem(entry), 120),
            kind: isPanelFile(entry) ? "panel" : "device",
            description: stated?.description?.trim()
              ? clampText(stated.description.trim(), 400)
              : null,
            tags: [
              ...new Set(
                (stated?.tags ?? [])
                  .map((tag) => tag.trim().slice(0, 40))
                  .filter((tag) => tag !== ""),
              ),
            ].slice(0, 16),
            quantity:
              quantity !== undefined && Number.isSafeInteger(quantity) && quantity >= 1
                ? quantity
                : null,
            hasBrief: files.has(sidecars.brief),
            placeholder: sources.get(entry)?.placeholder ?? false,
            fingerprint: yield* fingerprintOf(sources),
            sourcesModifiedAt: Math.max(0, ...[...sources.values()].map((file) => file.modifiedAt)),
            projectDirectory,
            outputDirectory: buildOutputDirectory(entry, projectDirectory),
            metadataPath: sidecars.metadata,
            briefPath: sidecars.brief,
            hasDefaultExport: sources.get(entry)?.hasDefaultExport ?? false,
            panel: stated?.panel ?? null,
          };
          return device;
        }),
        { concurrency: 8 },
      );
      return { devices, truncated };
    },
  );

  return DeviceCatalog.of({ scan });
});

export const layer = Layer.effect(DeviceCatalog, make);
