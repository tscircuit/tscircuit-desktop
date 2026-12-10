import { describe, expect, it } from "@effect/vitest";

import {
  layOutPanels,
  panelFiles,
  panelImportPath,
  panelItems,
} from "../../../src/tscircuit/batch/panelLayout.ts";

const options = { maxWidthMm: 100, maxHeightMm: 80, gapMm: 4, edgeMm: 5 };
const boards = (deviceId: string, count: number, widthMm: number, heightMm: number) =>
  Array.from({ length: count }, () => ({ deviceId, widthMm, heightMm }));

describe("layOutPanels", () => {
  it("fills rows with the tallest boards first and sizes the panel to what it holds", () => {
    const layout = layOutPanels(
      [...boards("small", 2, 20, 10), ...boards("tall", 3, 24, 30)],
      options,
    );

    expect(layout.tooLarge).toEqual([]);
    expect(layout.sheets).toHaveLength(1);
    const [sheet] = layout.sheets;
    // One row of three tall boards, then the two small ones centred under it.
    expect(sheet).toMatchObject({ widthMm: 90, heightMm: 54 });
    expect(sheet?.boards.map((board) => [board.deviceId, board.x, board.y])).toEqual([
      ["tall", -28, 7],
      ["tall", 0, 7],
      ["tall", 28, 7],
      ["small", -12, -17],
      ["small", 12, -17],
    ]);
  });

  it("starts another panel when the rows no longer fit, and names what fits no panel", () => {
    const layout = layOutPanels(
      [...boards("tall", 7, 24, 30), ...boards("huge", 1, 95, 20)],
      options,
    );

    expect(layout.tooLarge).toEqual(["huge"]);
    expect(layout.sheets.map((sheet) => sheet.boards.length)).toEqual([6, 1]);
    expect(layout.sheets.map((sheet) => panelItems(sheet))).toEqual([
      [{ deviceId: "tall", count: 6 }],
      [{ deviceId: "tall", count: 1 }],
    ]);
  });

  it("keeps boards a gap apart and inside the frame", () => {
    const { sheets } = layOutPanels(
      [...boards("a", 5, 30, 18), ...boards("b", 4, 22, 12), ...boards("c", 3, 15, 25)],
      options,
    );

    for (const sheet of sheets) {
      expect(sheet.widthMm).toBeLessThanOrEqual(options.maxWidthMm);
      expect(sheet.heightMm).toBeLessThanOrEqual(options.maxHeightMm);
      for (const [index, board] of sheet.boards.entries()) {
        expect(Math.abs(board.x) + board.widthMm / 2).toBeLessThanOrEqual(sheet.widthMm / 2 - 5);
        expect(Math.abs(board.y) + board.heightMm / 2).toBeLessThanOrEqual(sheet.heightMm / 2 - 5);
        for (const other of sheet.boards.slice(index + 1)) {
          const apartX = Math.abs(board.x - other.x) - (board.widthMm + other.widthMm) / 2;
          const apartY = Math.abs(board.y - other.y) - (board.heightMm + other.heightMm) / 2;
          expect(Math.max(apartX, apartY)).toBeGreaterThanOrEqual(options.gapMm - 0.011);
        }
      }
    }
  });
});

describe("panel files", () => {
  it("imports a device from wherever the panel sits", () => {
    expect(panelImportPath("panels/kit.circuit.tsx", "devices/a/a.circuit.tsx")).toBe(
      "../devices/a/a.circuit",
    );
    expect(panelImportPath("panels/kit.circuit.tsx", "buzzer.circuit.tsx")).toBe(
      "../buzzer.circuit",
    );
    expect(panelImportPath("panels/kit.circuit.tsx", "panels/parts/x.board.tsx")).toBe(
      "./parts/x.board",
    );
  });

  it("names one board file per sheet", () => {
    expect(panelFiles("kit", 3)).toEqual([
      "panels/kit.circuit.tsx",
      "panels/kit-2.circuit.tsx",
      "panels/kit-3.circuit.tsx",
    ]);
  });
});
