import { describe, expect, it, vi } from "vite-plus/test";

import { convertKiCad } from "../../src/tscircuit/convertKiCad";
import { readKiCadFiles } from "../../src/tscircuit/kiCadFiles";
import { openTsxInCircuitTab } from "../../src/tscircuit/circuitSurface";

const board = `(kicad_pcb (version 20241229) (generator "pcbnew")
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user "b.silkscreen")
          (37 "F.SilkS" user "f.silkscreen") (44 "Edge.Cuts" user))
  (gr_rect (start 10 10) (end 40 30) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts"))
  (gr_text "Rev A" (at 20 20) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15)))))`;
const schematic = `(kicad_sch (version 20250114) (generator "eeschema") (paper "A4") (lib_symbols)
  (text "Input" (at 20 20 0) (effects (font (size 1.27 1.27)))))`;
const footprint = `(footprint "TestPad" (layer "F.Cu")
  (pad "1" smd rect (at 0 0) (size 2 2) (layers "F.Cu" "F.Paste" "F.Mask")))`;
const symbols = `(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor")
  (symbol "Test" (property "Reference" "U" (at 0 0 0))
    (symbol "Test_0_1" (rectangle (start 0 0) (end 2 2) (stroke (width 0) (type default)) (fill (type none))))))`;

describe("native KiCad previews", () => {
  it.each([
    ["boards/Test.KICAD_PCB", board, "pcb_silkscreen_text"],
    ["test.kicad_sch", schematic, "schematic_text"],
    ["test.kicad_mod", footprint, "pcb_smtpad"],
    ["test.kicad_sym", symbols, "schematic_component"],
  ])(
    "opens %s from the file tree and converts the selected native source",
    (path, source, expected) => {
      const panel = { isOpen: false, activeSurfaceId: null, surfaces: [] };
      expect(openTsxInCircuitTab(panel, path, undefined)?.surfaces[0]).toMatchObject({
        kind: "circuit",
        relativePath: path,
      });
      expect(openTsxInCircuitTab(panel, path, 3)).toBeNull();
      const json = JSON.parse(convertKiCad({ path, files: { [path]: source } }).json);
      expect(json).toContainEqual(expect.objectContaining({ type: expected }));
    },
  );

  it("preserves the net label size and do-not-populate mark in a standalone schematic", () => {
    const path = "usb.kicad_sch";
    const source = `(kicad_sch (version 20250114) (generator "eeschema") (paper "A4") (lib_symbols)
      (global_label "PB7" (shape input) (at 30 20 0) (effects (font (size 1.27 1.27))))
      (symbol (lib_id "Device:R") (at 20 20 0) (unit 1) (dnp yes)
        (uuid 40af7da8-d014-4e80-8208-839041ca7792)
        (property "Reference" "R1" (at 20 20 0)) (property "Value" "1M" (at 20 22 0))))`;
    const json = JSON.parse(convertKiCad({ path, files: { [path]: source } }).json);
    expect(json).toContainEqual(
      expect.objectContaining({
        type: "schematic_net_label",
        text: "PB7",
        font_size: expect.closeTo(0.11289, 5),
      }),
    );
    expect(json).toContainEqual(
      expect.objectContaining({
        type: "schematic_component",
        symbol_display_value: "1M",
        do_not_place: true,
      }),
    );
  });

  it("writes the texts of a rotated unit of a multi-unit symbol where KiCad writes them", () => {
    const path = "gate.kicad_sch";
    const source = `(kicad_sch (version 20250114) (generator "eeschema")
      (uuid 0d5a9a54-4c0b-4b7e-8f0c-6b8a4c1d2e3f) (paper "A4")
      (lib_symbols (symbol "Test:Gate" (pin_names (offset 0))
        (property "Reference" "U" (at 0 5 0)) (property "Value" "Gate" (at 0 -5 0))
        (symbol "Gate_1_1" (pin input line (at -5.08 0 0) (length 2.54)
          (name "A" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))))
        (symbol "Gate_2_1" (pin input line (at -5.08 0 0) (length 2.54)
          (name "B" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27))))))))
      (symbol (lib_id "Test:Gate") (at 50 50 180) (unit 2)
        (uuid 5d0f2f0e-6f0b-4c4e-9d3a-0c1c2a8c7f11)
        (property "Reference" "U2" (at 50 45 0) (effects (font (size 1.27 1.27)) (justify left)))
        (property "Value" "Gate" (at 50 55 0) (effects (font (size 1.27 1.27)) (justify left)))
        (instances (project "gate" (path "/0d5a9a54-4c0b-4b7e-8f0c-6b8a4c1d2e3f" (reference "U2") (unit 2))))))`;
    const json = JSON.parse(convertKiCad({ path, files: { [path]: source } }).json);
    // The second unit is U2B. Its symbol is turned half way round, so the
    // left justified fields end at their position instead of starting there.
    expect(json).toContainEqual(
      expect.objectContaining({
        type: "schematic_text",
        text: "U2B",
        rotation: 0,
        anchor: "right",
      }),
    );
    expect(json).toContainEqual(
      expect.objectContaining({
        type: "schematic_text",
        text: "Gate",
        rotation: 0,
        anchor: "right",
      }),
    );
    // With no pin name offset the name sits above its pin and the number below.
    expect(json).toContainEqual(
      expect.objectContaining({ type: "schematic_text", text: "B", anchor: "bottom" }),
    );
    expect(json).toContainEqual(
      expect.objectContaining({ type: "schematic_text", text: "2", anchor: "top" }),
    );
  });

  it("opens the matching board and schematic of a project and picks up a native edit", async () => {
    const path = "nested/Rev 01.kicad_pro";
    const files: Record<string, string> = {
      [path]: "{}",
      "nested/Rev 01.kicad_pcb": board,
      "nested/Rev 01.kicad_sch": schematic,
    };
    const read = vi.fn(async (name: string) => files[name] ?? null);
    const rendered = async () =>
      convertKiCad({ path, files: await readKiCadFiles(path, read) }).json;
    const first = await rendered();
    expect(first).toContain("Rev A");
    expect(first).toContain("schematic_text");
    files["nested/Rev 01.kicad_pcb"] = board.replace("Rev A", "Rev B");
    const next = await rendered();
    expect(next).toContain("Rev B");
    expect(next).not.toContain("Rev A");
    expect(await readKiCadFiles("nested/Rev 01.kicad_pcb", read)).toEqual({
      "nested/Rev 01.kicad_pcb": files["nested/Rev 01.kicad_pcb"],
    });
  });

  it("reports missing, malformed, and standalone project files", async () => {
    await expect(readKiCadFiles("missing.kicad_pcb", async () => null)).rejects.toThrow(
      "missing.kicad_pcb",
    );
    expect(() =>
      convertKiCad({ path: "bad.kicad_pcb", files: { "bad.kicad_pcb": "invalid" } }),
    ).toThrow();
    expect(() =>
      convertKiCad({ path: "empty.kicad_pro", files: { "empty.kicad_pro": "{}" } }),
    ).toThrow("board or schematic");
  });
});
