import { expect, it } from "vite-plus/test";
import { createCircuithubService } from "@t3tools/shared/circuithub/service";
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

it("recovers new-only upload IDs once, saves quote files, and refreshes their revision after reopening", async () => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const files = ["kicad_pcb", "kicad_sch", "kicad_pro"].map((extension) => ({
    filename: `board.${extension}`,
    content: "design",
  }));
  const credentials = JSON.stringify({
    version: 1,
    clientId: "history-test",
    tokenEndpoint: "https://app.circuithub.com/oauth/token",
    revocationEndpoint: "https://app.circuithub.com/oauth/revoke",
    resource: "https://api.circuithub.com",
    accessToken: "cha_history_test",
    refreshToken: "chr_history_test",
    expiresAt: 40_000_000_000_000,
    renewAt: 39_000_000_000_000,
    scope: "read design issues",
  });
  const fetchFn: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    const method = init?.method ?? "GET";
    const path = parsed.pathname;
    calls.push({ method, path, body: init?.body });
    if (parsed.hostname === "storage.example") return new Response(null, { status: 200 });
    if (path === "/v1/upload-sessions")
      return Response.json({
        id: "session-new",
        imported: null,
        uploadUrls: files.map((file) => ({
          id: `id-${file.filename}`,
          filename: file.filename,
          size: new TextEncoder().encode(file.content).length,
          uploadUrl: `https://storage.example/${file.filename}`,
        })),
        importRequirements: { assumptions: [] },
      });
    if (path === "/v1/upload-sessions/session-new/import")
      throw new TypeError("Import response lost");
    if (path === "/v1/upload-sessions/session-new")
      return Response.json({
        id: "session-new",
        imported: { projectId: 12, id: 24 },
        importRequirements: { assumptions: [{ tag: "bom_columns", contents: ["MPN"] }] },
      });
    if (path === "/v1/projects/12/status") return Response.json({ id: 12, status: "complete" });
    if (path === "/v1/revisions/24/board")
      return Response.json({
        hasCamReport: true,
        design: { minPitchMm: 0.15, minHoleSizeMm: 0.3 },
      });
    if (path === "/v1/quotes") {
      const body = JSON.parse(String(init?.body));
      return Response.json({
        id: body.quantity,
        quantity: body.quantity,
        status: "ready",
        currency: "USD",
        orderable: false,
        offers: [
          {
            id: 7,
            service: "priority",
            price: { manufacturingTotal: "125.50", manufacturingUnitPrice: "25.10" },
          },
        ],
      });
    }
    if (path === "/v1/projects/12/bom") return Response.json({ bomLines: [] });
    throw new Error(`Unexpected test request: ${method} ${path}`);
  };
  const openService = () =>
    createCircuithubService({
      readSession: async () => credentials,
      writeSession: async () => true,
      clearSession: async () => {},
      openBrowser: async () => false,
      fetch: fetchFn,
    });
  const service = openService();
  const reopened = openService();
  const memory = memoryFiles();
  try {
    const response = await service.request({
      action: "create",
      workspace: "team",
      projectName: "board",
      projectId: null,
      exportClassification: "EAR99",
      quantities: [1, 5],
      files,
    });
    expect(response.ok).toBe(true);
    if (!response.quote) throw new Error("Missing recovered quote");
    await createQuoteHistoryStore(memory.files).save({ ...record, result: response.quote });
    const [saved] = await createQuoteHistoryStore(memory.files).load();
    expect(saved?.result).toMatchObject({
      projectId: 12,
      revisionId: 24,
      importAssumptions: ["BOM columns: MPN."],
    });
    expect(saved?.result.quotes.map((quote) => quote.quantity)).toEqual([1, 5]);
    expect(saved?.result.quotes[0]?.offers[0]?.total).toBe("125.50");
    expect(
      calls.filter((call) => call.method === "POST" && call.path.endsWith("/import")),
    ).toHaveLength(1);
    expect(
      calls.filter(
        (call) => call.method === "GET" && call.path === "/v1/upload-sessions/session-new",
      ),
    ).toHaveLength(1);
    expect(
      calls
        .filter((call) => call.path === "/v1/quotes")
        .map((call) => JSON.parse(String(call.body))),
    ).toEqual([
      { revisionId: 24, quantity: 1 },
      { revisionId: 24, quantity: 5 },
    ]);
    if (!saved) throw new Error("Missing reloaded quote");
    const beforeRefresh = calls.length;
    const refreshed = await reopened.request({
      action: "refresh",
      projectId: saved.result.projectId,
      revisionId: saved.result.revisionId,
      quantities: [1, 5],
    });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.quote).toMatchObject({ projectId: 12, revisionId: 24 });
    expect(
      calls
        .slice(beforeRefresh)
        .filter((call) => call.path === "/v1/quotes")
        .map((call) => JSON.parse(String(call.body))),
    ).toEqual([
      { revisionId: 24, quantity: 1 },
      { revisionId: 24, quantity: 5 },
    ]);
    expect(calls.slice(beforeRefresh).some((call) => call.path.includes("upload-sessions"))).toBe(
      false,
    );
  } finally {
    service.close();
    reopened.close();
  }
});
