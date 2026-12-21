import { expect, it } from "vite-plus/test";
import {
  CircuitHubHttpError,
  createApi,
  parseExportClassification,
  isBoardMeasured,
} from "./api.ts";

const TOKEN = "unit-test-bearer-secret";
it.each([false, true])(
  "reports the rejected operation and validation reason without credentials (nested=%s)",
  async (nested) => {
    const message = `Unsupported design format. Bearer ${TOKEN}; see https://storage.example/upload?sig=private`;
    const body = nested
      ? { error: { message, code: "VALIDATION_ERROR" } }
      : { error: message, code: "VALIDATION_ERROR" };
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () => Response.json(body, { status: 400 }),
    });
    const error = await api
      .createUploadSession({ workspace: "team", exportClassification: { tag: "EAR99" }, files: [] })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CircuitHubHttpError);
    expect(String(error)).toContain("POST /upload-sessions");
    expect(String(error)).toContain("HTTP 400");
    expect(String(error)).toContain("VALIDATION_ERROR");
    expect(String(error)).toContain("Unsupported design format");
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    expect(String(error)).not.toContain(TOKEN);
    expect(String(error)).not.toContain("sig=private");
  },
);

it("never echoes non-JSON error pages", async () => {
  const api = createApi({
    auth: TOKEN,
    signal: new AbortController().signal,
    fetch: async () => new Response(`<html>${TOKEN}</html>`, { status: 400 }),
  });
  const error = await api.board(1).catch((cause: unknown) => cause);
  expect(String(error)).toContain("GET /revisions/1/board");
  expect(String(error)).not.toContain(TOKEN);
  expect(String(error)).not.toContain("<html>");
});

it.each([
  { input: "EAR99", declaration: { tag: "EAR99" } },
  { input: "NotExportControlled", declaration: { tag: "not_export_controlled" } },
  { input: "not_export_controlled", declaration: { tag: "not_export_controlled" } },
  { input: "ITAR", declaration: { tag: "ITAR" } },
  { input: "3A001.a", declaration: { tag: "ECCN", contents: "3A001.A" } },
])(
  "opens an upload session using CircuitHub's tagged export declaration: $input",
  async ({ input, declaration }) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (JSON.stringify(body.exportClassification) !== JSON.stringify(declaration))
          return new Response(
            "Error in $.exportClassification: expected an Object, encountered String",
            { status: 400, headers: { "Content-Type": "text/plain;charset=utf-8" } },
          );
        return Response.json({ sessionId: "session-1", uploadUrls: [], imported: null });
      },
    });
    await expect(
      api.createUploadSession({
        workspace: "team",
        exportClassification: parseExportClassification(input),
        files: [{ filename: "board.kicad_pcb", size: 6 }],
      }),
    ).resolves.toEqual({ sessionId: "session-1", uploadUrls: [], imported: null });
  },
);

it.each([
  { status: 400, contentType: "text/plain;charset=utf-8", visible: true },
  { status: 401, contentType: "text/plain", visible: false },
  { status: 500, contentType: "text/plain", visible: false },
  { status: 400, contentType: "text/html", visible: false },
])(
  "shows safe plain-text validation only for client errors: $status $contentType",
  async ({ status, contentType, visible }) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () =>
        new Response(
          `Error in $.exportClassification: expected an Object, encountered String. Bearer ${TOKEN} https://storage.example/?sig=secret`,
          { status, headers: { "Content-Type": contentType } },
        ),
    });
    const error = await api.board(1).catch((cause: unknown) => cause);
    expect(String(error).includes("expected an Object")).toBe(visible);
    expect(String(error)).not.toContain(TOKEN);
    expect(String(error)).not.toContain("sig=secret");
  },
);

it.each([
  { challenge: 'Bearer error="invalid_token"', expectedRequests: 2 },
  { challenge: 'Bearer realm="CircuitHub"', expectedRequests: 1 },
])(
  "renews and retries once only for an API invalid_token challenge: $challenge",
  async ({ challenge, expectedRequests }) => {
    const rejected: (string | undefined)[] = [];
    let requests = 0;
    const api = createApi({
      auth: async (options) => {
        rejected.push(options.rejected);
        return options.rejected ? "cha_renewed" : "cha_first";
      },
      signal: new AbortController().signal,
      fetch: async (_url, init) => {
        requests++;
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          requests === 1 ? "Bearer cha_first" : "Bearer cha_renewed",
        );
        return new Response(null, { status: 401, headers: { "WWW-Authenticate": challenge } });
      },
    });
    await expect(api.workspaces()).rejects.toBeInstanceOf(CircuitHubHttpError);
    expect(requests).toBe(expectedRequests);
    expect(rejected).toEqual(expectedRequests === 2 ? [undefined, "cha_first"] : [undefined]);
  },
);

it.each([
  { hasCamReport: true, design: { minPitchMm: 0.15, minHoleSizeMm: 0.3 }, measured: true },
  { hasCamReport: false, design: { minPitchMm: 0.15, minHoleSizeMm: 0.3 }, measured: false },
  { hasCamReport: true, design: { minPitchMm: null, minHoleSizeMm: 0.3 }, measured: false },
  { hasCamReport: true, design: { minPitchMm: 0.15, minHoleSizeMm: null }, measured: false },
  { hasCamReport: true, design: {}, measured: false },
])("reads CAM measurements from board.design: $design", ({ measured, ...board }) => {
  expect(isBoardMeasured(board)).toBe(measured);
});

it("prefers new IDs over deprecated aliases without changing the internal revision fields", async () => {
  const api = createApi({
    auth: TOKEN,
    signal: new AbortController().signal,
    fetch: async (_url, init) =>
      Response.json(
        init?.method === "GET"
          ? {
              id: "session-new",
              sessionId: "session-old",
              uploadUrls: null,
              imported: { projectId: 12, id: 24, revisionId: 99 },
              importRequirements: { assumptions: [] },
            }
          : {
              revision: { projectId: 12, id: 24, revisionId: 99 },
              project: { projectId: 90, revisionId: 99 },
              importQueued: false,
              assumptions: [],
            },
      ),
  });
  expect(await api.getUploadSession("session-new")).toMatchObject({
    sessionId: "session-new",
    imported: { projectId: 12, revisionId: 24 },
  });
  expect(
    await api.importUploadSession("session-new", { tag: "existing_project", contents: 12 }),
  ).toEqual({ project: { projectId: 12, revisionId: 24 }, importQueued: false, assumptions: [] });
});

it.each([null, "", 0])(
  "rejects invalid new session IDs instead of falling back to an alias: %j",
  async (id) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () => Response.json({ id, sessionId: "legacy", imported: null, uploadUrls: [] }),
    });
    await expect(
      api.createUploadSession({
        workspace: "team",
        files: [],
        exportClassification: { tag: "EAR99" },
      }),
    ).rejects.toThrow("invalid upload session");
  },
);

it.each([undefined, null, 0, -1, 1.5, "24"])(
  "rejects invalid new revision IDs instead of falling back to an alias: %j",
  async (id) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () =>
        Response.json({
          revision: { projectId: 12, id, ...(id === undefined ? {} : { revisionId: 24 }) },
          project: { projectId: 12, revisionId: 24 },
          assumptions: [],
          importQueued: true,
        }),
    });
    await expect(
      api.importUploadSession("session", { tag: "existing_project", contents: 12 }),
    ).rejects.toThrow("invalid project revision");
  },
);

it.each(["NotExportControlled", "not_export_controlled"])(
  "uses the current export declaration when revising a %s project",
  async (tag) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () => Response.json({ exportClassification: { tag } }),
    });
    expect((await api.project(12)).exportClassification).toEqual({ tag: "not_export_controlled" });
  },
);

it.each(["awaiting_upload", "AwaitingUpload", "future_file_status"])(
  "accepts new-only session IDs with unconsumed file status %s",
  async (status) => {
    const api = createApi({
      auth: TOKEN,
      signal: new AbortController().signal,
      fetch: async () =>
        Response.json({
          id: "session-new",
          imported: null,
          uploadUrls: null,
          files: [{ id: "file-new", filename: "board.kicad_pcb", status }],
          importRequirements: { assumptions: [] },
        }),
    });
    const session = await api.getUploadSession("session-new");
    expect(session.sessionId).toBe("session-new");
    expect(session.imported).toBeNull();
  },
);
