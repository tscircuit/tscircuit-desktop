import { expect, it } from "vite-plus/test";
import { createQuoteHistoryStore, type SavedQuote } from "../../src/tscircuit/quoteHistory";
import { isHashedDirectory } from "../../src/tscircuit/builtCircuit";
import { safeCircuithubLink } from "../../src/tscircuit/circuithubQuote";

const record: SavedQuote = {
  version: 1,
  id: "saved-1",
  savedAt: "2026-11-29T12:00:00Z",
  sourceFile: "index.tsx",
  sourceHash: "hash-a",
  workspace: "team",
  projectTitle: "Sensor board",
  exportClassification: "EAR99",
  result: {
    projectId: 12,
    revisionId: 24,
    camReady: true,
    unresolvedParts: [],
    quotes: [
      {
        id: 42,
        quantity: 1,
        currency: "USD",
        status: "ready",
        orderable: true,
        offers: [],
        blockers: [],
      },
    ],
  },
};
function memoryFiles() {
  const disk = new Map<string, string>();
  return {
    disk,
    files: {
      async list(directory: string) {
        return {
          paths: directory === "" ? (disk.size ? [".circuithub-quotes"] : []) : [...disk.keys()],
          truncated: false,
        };
      },
      async read(path: string) {
        const contents = disk.get(path);
        if (!contents) throw new Error("Missing file");
        return contents;
      },
      async write(path: string, contents: string) {
        disk.set(path, contents);
      },
    },
  };
}
it("reopens project/revision/quote IDs from disk after constructing a fresh store, excluding account data", async () => {
  const { files, disk } = memoryFiles();
  await createQuoteHistoryStore(files).save(
    Object.assign({}, record, { accessToken: "secret", account: { refreshToken: "secret" } }),
  );
  expect(await createQuoteHistoryStore(files).load()).toEqual([record]);
  expect([...disk.values()].join("")).not.toContain("secret");
  expect(isHashedDirectory(".circuithub-quotes")).toBe(false);
});
it("preserves every result when two app tabs save concurrently, including refreshes of an older revision", async () => {
  const { files, disk } = memoryFiles();
  const first = createQuoteHistoryStore(files);
  const second = createQuoteHistoryStore(files);
  const refreshed = { ...record, id: "saved-2", savedAt: "2026-11-29T13:00:00Z" };
  await Promise.all([first.save(record), second.save(refreshed)]);
  expect(disk.size).toBe(2);
  expect(await createQuoteHistoryStore(files).load()).toEqual([refreshed, record]);
});
it("reports read, schema and write failures without overwriting or silently treating damaged history as empty", async () => {
  const { files, disk } = memoryFiles();
  disk.set(".circuithub-quotes/bad.json", "{broken");
  await expect(createQuoteHistoryStore(files).load()).rejects.toThrow();
  expect(disk.get(".circuithub-quotes/bad.json")).toBe("{broken");
  await expect(
    createQuoteHistoryStore({
      ...files,
      write: async () => {
        throw new Error("Read-only project");
      },
    }).save(record),
  ).rejects.toThrow("Read-only project");
  await expect(
    createQuoteHistoryStore({
      ...files,
      list: async () => ({ paths: [], truncated: true }),
    }).load(),
  ).rejects.toThrow("incomplete");
});
it("blocks unsafe links in project-saved quotes", () => {
  for (const value of [
    "javascript:alert(1)",
    "https://circuithub.com.evil.test/",
    "https://user:pass@app.circuithub.com/",
    "http://app.circuithub.com/",
  ])
    expect(safeCircuithubLink(value)).toBeNull();
  expect(safeCircuithubLink("https://app.circuithub.com/projects/12")).toBe(
    "https://app.circuithub.com/projects/12",
  );
});
