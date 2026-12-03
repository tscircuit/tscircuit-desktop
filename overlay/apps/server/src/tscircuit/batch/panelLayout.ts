/**
 * tscircuit batch: lays boards out on manufacturing panels and writes the panel as a board file.
 * A panel imports each device's board and places a copy per position, so a panel is built by
 * `tsci build` like any other board and always reflects the devices as they are now.
 */
import type { BatchPanelItem, BatchPanelMethod } from "@t3tools/contracts";

export interface PanelBoard {
  readonly deviceId: string;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface PanelOptions {
  /** The largest finished panel, frame included. */
  readonly maxWidthMm: number;
  readonly maxHeightMm: number;
  readonly gapMm: number;
  readonly edgeMm: number;
}

export const DEFAULT_PANEL_OPTIONS: PanelOptions & { readonly method: BatchPanelMethod } = {
  maxWidthMm: 100,
  maxHeightMm: 100,
  gapMm: 4,
  edgeMm: 5,
  method: "tab-routing",
};

export interface PlacedBoard extends PanelBoard {
  /** The board's centre, in millimetres from the panel's centre, with y going up. */
  readonly x: number;
  readonly y: number;
}

export interface PanelSheet {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly boards: ReadonlyArray<PlacedBoard>;
}

export interface PanelLayout {
  readonly sheets: ReadonlyArray<PanelSheet>;
  /** Devices whose board is larger than an empty panel. */
  readonly tooLarge: ReadonlyArray<string>;
}

const round = (millimetres: number) => Math.round(millimetres * 100) / 100;

interface Row {
  readonly boards: Array<PanelBoard>;
  width: number;
  height: number;
}

function finishSheet(rows: ReadonlyArray<Row>, options: PanelOptions): PanelSheet {
  const contentWidth = Math.max(...rows.map((row) => row.width));
  const contentHeight =
    rows.reduce((sum, row) => sum + row.height, 0) + options.gapMm * (rows.length - 1);
  const boards: PlacedBoard[] = [];
  let top = contentHeight / 2;
  for (const row of rows) {
    // Each row is centred, so a short last row does not hang off one side of the panel.
    let left = -row.width / 2;
    for (const board of row.boards) {
      boards.push({
        ...board,
        x: round(left + board.widthMm / 2),
        y: round(top - row.height / 2),
      });
      left += board.widthMm + options.gapMm;
    }
    top -= row.height + options.gapMm;
  }
  return {
    widthMm: round(contentWidth + options.edgeMm * 2),
    heightMm: round(contentHeight + options.edgeMm * 2),
    boards,
  };
}

/**
 * Fills rows left to right with the tallest boards first, and starts a new panel when a row
 * would not fit. Boards keep their orientation. The same input always gives the same panels.
 */
export function layOutPanels(
  boards: ReadonlyArray<PanelBoard>,
  options: PanelOptions,
): PanelLayout {
  const innerWidth = options.maxWidthMm - options.edgeMm * 2;
  const innerHeight = options.maxHeightMm - options.edgeMm * 2;
  const tooLarge = new Set<string>();
  const fitting = boards.filter((board) => {
    const fits = board.widthMm <= innerWidth && board.heightMm <= innerHeight;
    if (!fits) tooLarge.add(board.deviceId);
    return fits;
  });
  const ordered = fitting.toSorted(
    (left, right) =>
      right.heightMm - left.heightMm ||
      right.widthMm - left.widthMm ||
      left.deviceId.localeCompare(right.deviceId),
  );

  const sheets: PanelSheet[] = [];
  let rows: Row[] = [];
  let usedHeight = 0;
  for (const board of ordered) {
    const row = rows.at(-1);
    if (row !== undefined && row.width + options.gapMm + board.widthMm <= innerWidth) {
      row.boards.push(board);
      row.width += options.gapMm + board.widthMm;
      continue;
    }
    // Rows only get shorter, so the first board of a row sets its height.
    const heightWithRow = usedHeight + (rows.length > 0 ? options.gapMm : 0) + board.heightMm;
    if (rows.length > 0 && heightWithRow > innerHeight) {
      sheets.push(finishSheet(rows, options));
      rows = [];
      usedHeight = 0;
    }
    usedHeight += (rows.length > 0 ? options.gapMm : 0) + board.heightMm;
    rows.push({ boards: [board], width: board.widthMm, height: board.heightMm });
  }
  if (rows.length > 0) sheets.push(finishSheet(rows, options));
  return { sheets, tooLarge: [...tooLarge] };
}

/** How many of each device a panel holds, in the order they are first placed. */
export function panelItems(sheet: PanelSheet): BatchPanelItem[] {
  const counts = new Map<string, number>();
  for (const board of sheet.boards)
    counts.set(board.deviceId, (counts.get(board.deviceId) ?? 0) + 1);
  return [...counts].map(([deviceId, count]) => ({ deviceId, count }));
}

/** The first line of a panel file the app wrote. Its layout is replaced when the panel is saved. */
export const PANEL_MARKER = "// tscircuit batch: panel";

/** `panels/kit.circuit.tsx` importing `devices/a/a.circuit.tsx` → `../devices/a/a.circuit` */
export function panelImportPath(panelFile: string, deviceFile: string): string {
  const from = panelFile.split("/").slice(0, -1);
  const to = deviceFile.replace(/\.tsx$/i, "").split("/");
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared += 1;
  const up = from.length - shared;
  const rest = to.slice(shared).join("/");
  return up === 0 ? `./${rest}` : `${"../".repeat(up)}${rest}`;
}

/** Device names end up in a comment, so nothing in one may close it or start a new line. */
const commentText = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/\*\//g, "* /");

export function panelSource(input: {
  readonly panelFile: string;
  readonly title: string;
  readonly sheet: PanelSheet;
  readonly method: BatchPanelMethod;
  readonly deviceNames: ReadonlyMap<string, string>;
}): string {
  const components = new Map<string, string>();
  for (const board of input.sheet.boards) {
    if (!components.has(board.deviceId))
      components.set(board.deviceId, `Device${components.size + 1}`);
  }
  const counts = new Map(panelItems(input.sheet).map((item) => [item.deviceId, item.count]));
  const imports = [...components].map(
    ([deviceId, component]) =>
      `import ${component} from ${JSON.stringify(panelImportPath(input.panelFile, deviceId))}; ` +
      `// ${commentText(input.deviceNames.get(deviceId) ?? deviceId)} ×${counts.get(deviceId) ?? 1}`,
  );
  const placements = input.sheet.boards.map(
    (board) =>
      `    <subpanel pcbX={${board.x}} pcbY={${board.y}} layoutMode="grid">` +
      `<${components.get(board.deviceId)} /></subpanel>`,
  );
  return [
    PANEL_MARKER,
    `// ${commentText(input.title)}. Laid out by tscircuit batch: save the panel again to change it.`,
    ...imports,
    "",
    "export default () => (",
    `  <panel layoutMode="none" width="${input.sheet.widthMm}mm" height="${input.sheet.heightMm}mm" ` +
      `panelizationMethod="${input.method}">`,
    ...placements,
    "  </panel>",
    ");",
    "",
  ].join("\n");
}

/** Board files for a panel that needs `count` sheets: `panels/kit.circuit.tsx`, `kit-2`, … */
export const panelFiles = (slug: string, count: number): string[] =>
  Array.from({ length: count }, (_unused, index) =>
    index === 0 ? `panels/${slug}.circuit.tsx` : `panels/${slug}-${index + 1}.circuit.tsx`,
  );

export const panelMetadataFile = (panelFile: string): string =>
  panelFile.replace(/\.circuit\.tsx$/i, ".device.json");
