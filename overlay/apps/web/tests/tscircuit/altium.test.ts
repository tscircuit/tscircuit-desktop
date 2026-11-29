import { serializeAltiumPcbDocToBinary, serializeAltiumSchDocToBinary } from "altiumts";
import { isWorkspacePreviewEntryPath } from "@t3tools/shared/filePreview";
import { expect, it } from "vite-plus/test";
import { convertAltium } from "../../src/tscircuit/convertAltium";
import { openTsxInCircuitTab } from "../../src/tscircuit/circuitSurface";

const pcb =
  "|RECORD=Board|KIND=Protel_Advanced_PCB|VERSION=5.00|KIND0=0|VX0=0mil|VY0=0mil|KIND1=0|VX1=500mil|VY1=0mil|KIND2=0|VX2=500mil|VY2=300mil|KIND3=0|VX3=0mil|VY3=300mil\r\n|RECORD=Track|LAYER=TOP|X1=20mil|Y1=10mil|X2=200mil|Y2=20mil|WIDTH=8mil\r\n";
const schematic =
  "|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\r\n|RECORD=31|SHEETSTYLE=0\r\n|RECORD=4|LOCATION.X=40|LOCATION.Y=90|TEXT=Input supply\r\n";
const text = (s: string) => new TextEncoder().encode(s).buffer;

it.each([
  ["nested/Driver.PCBDOC", pcb, serializeAltiumPcbDocToBinary, "pcb_trace"],
  ["nested/Driver.SchDoc", schematic, serializeAltiumSchDocToBinary, "schematic_text"],
] as const)(
  "reads original text and compound-binary geometry for %s",
  (path, source, serialize, type) => {
    const panel = { isOpen: false, activeSurfaceId: null, surfaces: [] };
    expect(isWorkspacePreviewEntryPath(path)).toBe(true);
    expect(openTsxInCircuitTab(panel, path, undefined)?.surfaces[0]).toMatchObject({
      kind: "circuit",
      relativePath: path,
    });
    expect(openTsxInCircuitTab(panel, path, 3)).toBeNull();
    const ascii = convertAltium(path, text(source));
    const binary = convertAltium(path, Uint8Array.from(serialize(source)).buffer);
    expect(ascii.source).toBe(source);
    expect(binary.source).toBeNull();
    for (const result of [ascii, binary])
      expect(JSON.parse(result.json!)).toContainEqual(expect.objectContaining({ type }));
  },
);

it("resolves only boards and sheets inside the project workspace", () => {
  const source = [
    "[Design]",
    "Version=1.0",
    ...[
      "Sheets\\CPU.SchDoc",
      "../Board.PcbDoc",
      "../../Other.SchDoc",
      "C:\\Shared\\Part.SchDoc",
      "Devices.PcbLib",
    ].map((name, index) => `[Document${index + 1}]\r\nDocumentPath=${name}`),
  ].join("\r\n");
  expect(convertAltium("rev A/Board.PrjPCB", text(source)).documents).toEqual([
    { name: "Sheets\\CPU.SchDoc", path: "rev A/Sheets/CPU.SchDoc" },
    { name: "../Board.PcbDoc", path: "Board.PcbDoc" },
    { name: "../../Other.SchDoc", path: null },
    { name: "C:\\Shared\\Part.SchDoc", path: null },
  ]);
  expect(isWorkspacePreviewEntryPath("Parts.PcbLib")).toBe(false);
  expect(() => convertAltium("Invalid.PcbDoc", text("not a board"))).toThrow();
  expect(() => convertAltium("Wrong.SchDoc", text(pcb))).toThrow("different Altium document type");
});
