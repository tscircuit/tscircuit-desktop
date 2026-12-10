/**
 * tscircuit batch: which files in a project are devices, what a device's sources are, and where
 * `tsci build` puts its output. Paths here are relative to the project folder and use "/".
 */

const BOARD_FILE = /\.(?:circuit|board)\.tsx$/i;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "out", "coverage"]);

/** The files `tsci build` treats as boards by default. */
export const isBoardFile = (path: string): boolean => BOARD_FILE.test(path);

/** Dependencies, build output and hidden folders hold no devices. */
export const shouldWalkDirectory = (name: string): boolean =>
  !name.startsWith(".") && !SKIPPED_DIRECTORIES.has(name);

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const directoryName = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const joinPath = (directory: string, name: string) =>
  directory === "" ? name : `${directory}/${name}`;

/** `devices/usb-hub/usb-hub.circuit.tsx` → `usb-hub` */
export const boardFileStem = (path: string): string => baseName(path).replace(BOARD_FILE, "");

/**
 * A board whose name says it is a manufacturing panel of other boards, or that sits in a
 * panels folder. Panels are listed apart from devices and are not handed to device agents.
 */
export const isPanelFile = (path: string): boolean =>
  /(^|\/)panels?\//i.test(path) || /^panel[-_\d]*$/i.test(boardFileStem(path));

/**
 * Where `tsci build <entry>` writes, given the folder it treats as the project: the nearest one
 * at or above the board that holds a package.json. Mirrors the CLI's own naming.
 */
export function buildOutputDirectory(entry: string, projectDirectory: string): string {
  const withinProject = projectDirectory === "" ? entry : entry.slice(projectDirectory.length + 1);
  const outputName = withinProject.replace(/(?:\.board|\.circuit)?\.tsx$/i, "");
  return joinPath(joinPath(projectDirectory, "dist"), outputName);
}

/** The folders a board could belong to as a project, nearest first, ending with the root. */
export function projectDirectoryCandidates(entry: string): string[] {
  const candidates: string[] = [];
  for (let directory = directoryName(entry); ; directory = directoryName(directory)) {
    candidates.push(directory);
    if (directory === "") return candidates;
  }
}

/**
 * Where a device keeps what the project says about it. A device with a folder to itself uses
 * `device.json` and `brief.md` there; one that shares its folder with other boards uses files
 * named after it, such as `usb-hub.device.json`.
 */
export function deviceSidecarPaths(
  entry: string,
  ownsDirectory: boolean,
): { readonly metadata: string; readonly brief: string } {
  const directory = directoryName(entry);
  if (ownsDirectory && directory !== "") {
    return { metadata: joinPath(directory, "device.json"), brief: joinPath(directory, "brief.md") };
  }
  const stem = boardFileStem(entry);
  return {
    metadata: joinPath(directory, `${stem}.device.json`),
    brief: joinPath(directory, `${stem}.brief.md`),
  };
}

const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]+)\1/g;

/** The relative modules a source file imports, as written. Packages are not a board's own sources. */
export function relativeImports(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    const specifier = match[2];
    if (specifier !== undefined) found.add(specifier);
  }
  return [...found];
}

const RESOLVE_SUFFIXES = ["", ".tsx", ".ts", ".jsx", ".js", ".json", "/index.tsx", "/index.ts"];

/**
 * The files an import could mean, most likely first. Null when it leaves the project folder.
 */
export function importCandidates(fromFile: string, specifier: string): string[] | null {
  const parts = directoryName(fromFile).split("/").filter(Boolean);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const target = parts.join("/");
  return target === "" ? null : RESOLVE_SUFFIXES.map((suffix) => `${target}${suffix}`);
}

/** Folder and file names a new device is created under. */
export const newDevicePaths = (slug: string) => {
  const directory = `devices/${slug}`;
  return {
    directory,
    entry: `${directory}/${slug}.circuit.tsx`,
    metadata: `${directory}/device.json`,
    brief: `${directory}/brief.md`,
  };
};

/** `usb-hub` → `UsbHub`, for the component a new board file exports. */
export const componentNameFor = (slug: string): string => {
  const name = slug
    .split("-")
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join("");
  return /^[A-Z]/.test(name) ? name : `Device${name}`;
};
