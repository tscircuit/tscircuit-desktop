import { expect, it } from "vite-plus/test";
import type { ProjectReader } from "../../src/tscircuit/projectFsMap";
import { resolveAltiumDocuments } from "../../src/tscircuit/resolveAltiumDocuments";

it.each([
  {
    name: "filename",
    files: ["Board.PcbDoc"],
    reference: "board.PCBDOC",
    expected: "Board.PcbDoc",
  },
  {
    name: "nested directories",
    files: ["Design/Sheets/Driver.SchDoc"],
    reference: "design/sheets/driver.SCHDOC",
    expected: "Design/Sheets/Driver.SchDoc",
  },
  {
    name: "exact match before folded matches",
    files: ["Board.PcbDoc", "BOARD.PCBDOC"],
    reference: "Board.PcbDoc",
    expected: "Board.PcbDoc",
  },
  {
    name: "ambiguous filename",
    files: ["Board.PcbDoc", "BOARD.PCBDOC"],
    reference: "board.pcbdoc",
    expected: "board.pcbdoc",
  },
  {
    name: "ambiguous directory",
    files: ["Layout/Board.PcbDoc", "LAYOUT/Board.PcbDoc"],
    reference: "layout/board.pcbdoc",
    expected: "layout/board.pcbdoc",
  },
  {
    name: "missing file",
    files: ["Other.SchDoc"],
    reference: "Missing.SchDoc",
    expected: "Missing.SchDoc",
  },
  {
    name: "truncated listing",
    files: ["Board.PcbDoc"],
    reference: "board.pcbdoc",
    expected: "board.pcbdoc",
    truncated: true,
  },
  {
    name: "exact match in truncated listing",
    files: ["Layout/Board.PcbDoc"],
    reference: "Layout/Board.PcbDoc",
    expected: "Layout/Board.PcbDoc",
    truncated: true,
  },
])("resolves $name without guessing", async ({ files, reference, expected, truncated = false }) => {
  const entries = new Map<string, "file" | "directory">();
  for (const path of files) {
    entries.set(path, "file");
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      entries.set(parts.slice(0, depth).join("/"), "directory");
    }
  }
  const list: ProjectReader["list"] = async (directory) => ({
    entries: [...entries]
      .filter(([path]) => path.slice(0, Math.max(0, path.lastIndexOf("/"))) === directory)
      .map(([path, kind]) => ({ path, kind })),
    truncated,
  });
  expect(await resolveAltiumDocuments([{ name: reference, path: reference }], list)).toEqual([
    { name: reference, path: expected },
  ]);
});

it("keeps unavailable and outside-workspace references unchanged", async () => {
  const documents = [
    { name: "Board.PcbDoc", path: "Board.PcbDoc" },
    { name: "C:\\Shared\\External.SchDoc", path: null },
  ];
  expect(await resolveAltiumDocuments(documents, async () => null)).toEqual(documents);
});
