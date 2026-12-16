import * as Schema from "effect/Schema";
import { CircuithubResponse } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createCircuithubService,
  validateProject,
} from "../../../src/tscircuit/circuithub/service.ts";
import { checkoutUrl } from "../../../src/tscircuit/circuithub/api.ts";
import type { CircuithubRequest } from "@t3tools/contracts";

const ACCESS = "cha_test_access";
const CREDENTIALS = {
  version: 1 as const,
  clientId: "desktop",
  tokenEndpoint: "https://app.circuithub.com/oauth/token",
  revocationEndpoint: "https://app.circuithub.com/oauth/revoke",
  resource: "https://api.circuithub.com",
  accessToken: ACCESS,
  refreshToken: "chr_test_refresh",
  expiresAt: 40_000_000_000_000,
  renewAt: 39_000_000_000_000,
  scope: "read design issues",
};
const TOKEN = JSON.stringify(CREDENTIALS);
const input = (): Extract<CircuithubRequest, { action: "create" }> => ({
  action: "create",
  workspace: "my-team",
  projectName: "board",
  projectId: null,
  exportClassification: "EAR99",
  quantities: [1, 5],
  files: ["kicad_sch", "kicad_pcb", "kicad_pro"].map((ext) => ({
    filename: `board.${ext}`,
    content: "design",
  })),
});
const decodeResponse = Schema.decodeUnknownSync(CircuithubResponse);
function setup(
  options: {
    failAuth?: boolean;
    initialToken?: string | null;
    importFailed?: boolean;
    provisional?: boolean;
    manual?: boolean;
    rich?: boolean;
    price?: Record<string, unknown>;
    productType?: string;
    quoteFailure?: number;
    bomFailure?: boolean;
    onQuote?: (options: { quantity: number; signal: AbortSignal | null | undefined }) => void;
    duplicateName?: boolean;
    importResponses?: (Response | Error)[];
    sessionImported?: boolean;
    idShape?: "new" | "legacy" | "dual";
    importQueued?: boolean;
    assumptions?: unknown[];
    projectClassification?: { tag: "EAR99" } | null;
    sessionFailure?: string;
  } = {},
) {
  const calls: { url: string; method: string; headers: Headers; body: unknown }[] = [];
  const idShape = options.idShape ?? "legacy";
  const revision = {
    projectId: 12,
    ...(idShape !== "legacy" ? { id: 24 } : {}),
    ...(idShape !== "new" ? { revisionId: 24 } : {}),
  };
  const sessionIds = {
    ...(idShape !== "legacy" ? { id: "session-1" } : {}),
    ...(idShape !== "new" ? { sessionId: "session-1" } : {}),
  };
  let quoteFailed = false;
  let stored = options.initialToken === undefined ? TOKEN : options.initialToken;
  const fetchFn: typeof fetch = async (url, init) => {
    const value = String(url);
    calls.push({
      url: value,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
    if (value.startsWith("https://storage.example/")) return new Response(null, { status: 200 });
    if (options.failAuth) return new Response("not authorized", { status: 401 });
    const endpoint = new URL(value).pathname;
    if (endpoint === "/v1/workspaces")
      return json({
        workspaces: [
          { id: 1, slug: "my-team", name: "My team" },
          { id: 2, slug: "personal" },
        ],
      });
    if (endpoint === "/v1/projects/12")
      return json({
        exportClassification:
          options.projectClassification === undefined
            ? { tag: "EAR99" }
            : options.projectClassification,
      });
    if (endpoint === "/v1/upload-sessions" && options.sessionFailure)
      return Response.json(
        { code: options.sessionFailure, error: "Classification not accepted" },
        { status: 422 },
      );
    if (endpoint === "/v1/upload-sessions/session-1")
      return json({
        ...sessionIds,
        imported: options.sessionImported ? revision : null,
        importRequirements: { assumptions: options.assumptions ?? [] },
      });
    if (endpoint === "/v1/upload-sessions")
      return json({
        ...sessionIds,
        imported: null,
        importRequirements: { assumptions: options.assumptions ?? [] },
        uploadUrls: input().files.map((file) => ({
          filename: file.filename,
          ...(idShape !== "legacy" ? { id: `id-${file.filename}` } : {}),
          ...(idShape !== "new" ? { fileId: `id-${file.filename}` } : {}),
          size: new TextEncoder().encode(file.content).length,
          uploadUrl: `https://storage.example/${file.filename}`,
        })),
      });
    if (endpoint === "/v1/upload-sessions/session-1/import" && options.duplicateName)
      return Response.json(
        {
          code: "PROJECT_NAME_TAKEN",
          error: "That title is unavailable",
        },
        { status: 409 },
      );
    if (endpoint === "/v1/upload-sessions/session-1/import") {
      const reply = options.importResponses?.shift();
      if (reply instanceof Error) throw reply;
      return (
        reply ??
        json({
          ...(idShape !== "legacy" ? { revision } : {}),
          ...(idShape !== "new" ? { project: revision } : {}),
          importQueued: options.importQueued ?? true,
          assumptions: options.assumptions ?? [],
        })
      );
    }
    if (endpoint.endsWith("/status"))
      return json({ status: options.importFailed ? "failed" : "complete" });
    if (endpoint.endsWith("/board"))
      return json({
        hasCamReport: !options.provisional,
        design: { minPitchMm: 0.15, minHoleSizeMm: 0.3 },
      });
    if (endpoint.endsWith("/bom") && options.bomFailure) return new Response(null, { status: 503 });
    if (endpoint.endsWith("/bom"))
      return json({ bomLines: [{ status: "unresolved", placements: [{ ref: "U1" }] }] });
    if (endpoint === "/v1/quotes") {
      const body = JSON.parse(String(init?.body));
      options.onQuote?.({ quantity: body.quantity, signal: init?.signal });
      if (body.quantity === options.quoteFailure && !quoteFailed) {
        quoteFailed = true;
        return new Response(null, { status: 503 });
      }
      return json({
        id: body.quantity,
        quantity: body.quantity,
        status: options.manual ? "manual_quote_required" : "ready",
        state: "current",
        currency: "EUR",
        type: options.productType,
        ...(options.rich
          ? {
              revisionNumber: 3,
              type: "assembled",
              createdAt: "2026-11-29T12:00:00Z",
              expiresAt: "2026-11-29T13:00:00Z",
              locked: false,
              blockers: [{ code: "insufficient_stock", bomLineIds: [42] }],
              promotions: [
                {
                  type: "grid_proto",
                  quantity: body.quantity,
                  status: "out_of_capacity",
                  summary: "Capacity unavailable",
                  estimate: {
                    quantity: 1,
                    totalPrice: "10.00",
                    unitPrice: "10.00",
                    priorityTotalPrice: null,
                    savings: null,
                  },
                },
              ],
              designFeedback: [
                {
                  id: "grid_proto",
                  type: "grid_proto",
                  summary: "Change board thickness",
                  reasons: ["Use 1.6mm"],
                  potential: null,
                  docsUrl: "javascript:alert(1)",
                },
              ],
            }
          : {}),
        orderable: !options.manual,
        manualQuoteReasons: options.manual
          ? [{ code: "board_capabilities", message: "Board requires manual pricing." }]
          : [],
        offers: options.manual
          ? []
          : [
              {
                id: 7,
                service: "Grid Proto",
                checkoutUrl: "https://app.circuithub.com/checkout/7",
                fabricationCountry: options.rich ? "US" : null,
                assemblyLine: options.rich ? "us_grid" : null,
                shipDate: { earliest: "2026-12-08", latest: "2026-12-10" },
                type: options.productType,
                price: options.price ?? {
                  manufacturingTotal: "125.50",
                  manufacturingUnitPrice: "25.10",
                  ...(options.rich
                    ? {
                        lineItems: [
                          { type: "custom", label: "Consignment handling", amount: "145.50" },
                        ],
                        manufacturingSubtotal: "145.50",
                        discounts: [
                          { type: "account", code: null, label: "Your pricing", amount: "20.00" },
                        ],
                        excludes: ["shipping", "tax"],
                      }
                    : {}),
                },
              },
            ],
      });
    }
    throw new Error(`Unexpected URL: ${value}`);
  };
  const service = createCircuithubService({
    readSession: async () => stored,
    writeSession: async (value) => {
      stored = value;
      return true;
    },
    clearSession: async () => {
      stored = null;
    },
    openBrowser: async () => true,
    fetch: fetchFn,
    pause: async (signal) => signal.throwIfAborted(),
  });
  return { service, calls, stored: () => stored };
}

describe("CircuitHub integration", () => {
  it("carries vendor quote details through the shared wire contract without inferring or re-discounting prices", async () => {
    const { service } = setup({ rich: true });
    try {
      const result = decodeResponse(await service.request({ ...input(), quantities: [1] }));
      expect(result.quote?.quotes[0]).toMatchObject({
        revisionNumber: 3,
        state: "current",
        type: "assembled",
        locked: false,
        expiresAt: "2026-11-29T13:00:00Z",
        blockerDetails: [{ code: "insufficient_stock", bomLineIds: [42] }],
        promotions: [
          { status: "out_of_capacity", estimate: { priorityTotalPrice: null, savings: null } },
        ],
        designFeedback: [{ docsUrl: null, potential: null, reasons: ["Use 1.6mm"] }],
        offers: [
          {
            fabricationCountry: "US",
            assemblyLine: "us_grid",
            total: "125.50",
            shipDate: { earliest: "2026-12-08", latest: "2026-12-10" },
            breakdown: {
              lineItems: [{ label: "Consignment handling", amount: "145.50" }],
              manufacturingSubtotal: "145.50",
              discounts: [{ amount: "20.00" }],
              excludes: ["shipping", "tax"],
            },
          },
        ],
      });
    } finally {
      service.close();
    }
  });
  it("keeps unavailable legacy breakdowns unknown rather than inventing zero discounts", async () => {
    const { service } = setup();
    try {
      const result = decodeResponse(await service.request({ ...input(), quantities: [1] }));
      expect(result.quote?.quotes[0]?.offers[0]?.breakdown).toEqual({
        lineItems: null,
        manufacturingSubtotal: null,
        discounts: null,
        excludes: ["shipping", "tax"],
      });
    } finally {
      service.close();
    }
  });

  it("preserves manual quote status and vendor reasons without manufacturing offers", async () => {
    const { service } = setup({ manual: true });
    const result = await service.request({ ...input(), quantities: [1] });
    expect(result.ok).toBe(true);
    expect(result.quote?.quotes).toMatchObject([
      {
        status: "manual_quote_required",
        orderable: false,
        offers: [],
        manualQuoteReasons: [
          { code: "board_capabilities", message: "Board requires manual pricing." },
        ],
      },
    ]);
  });

  it("quotes the complete project without leaking credentials to upload URLs or the renderer", async () => {
    const { service, calls } = setup();
    const result = await service.request(input());
    expect(result.ok).toBe(true);
    expect(result.quote).toMatchObject({
      projectId: 12,
      revisionId: 24,
      camReady: true,
      unresolvedParts: ["U1"],
    });
    expect(result.quote?.quotes.map((q) => q.quantity)).toEqual([1, 5]);
    expect(result.quote?.quotes[0]).toMatchObject({
      status: "ready",
      orderable: true,
      offers: [{ total: "125.50", checkoutUrl: "https://app.circuithub.com/checkout/7" }],
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    const uploads = calls.filter((call) => call.url.startsWith("https://storage.example/"));
    expect(uploads).toHaveLength(3);
    expect(uploads.every((call) => [...call.headers].length === 0)).toBe(true);
    for (const upload of uploads) expect(upload.body).toEqual(new TextEncoder().encode("design"));
    const session = calls.find((call) => new URL(call.url).pathname === "/v1/upload-sessions");
    expect(new URL(session!.url).searchParams.get("workspace")).toBe("my-team");
    expect(JSON.parse(String(session?.body))).toEqual({
      exportClassification: { tag: "EAR99" },
      files: input().files.map((file) => ({ filename: file.filename, size: 6 })),
    });
    const imported = calls.find((call) => call.url.endsWith("/import"));
    expect(JSON.parse(String(imported?.body))).toEqual({
      target: { tag: "new_project", contents: "board" },
    });
    expect(
      calls
        .filter((call) => call.url.startsWith("https://api.circuithub.com/"))
        .every((call) => call.headers.get("Authorization") === `Bearer ${ACCESS}`),
    ).toBe(true);
    expect(calls.some((call) => /order|purchase/.test(new URL(call.url).pathname))).toBe(false);
    service.close();
  });

  it("refreshes an uploaded revision without uploading or creating another project", async () => {
    const { service, calls } = setup({ provisional: true });
    const result = await service.request({
      action: "refresh",
      projectId: 12,
      revisionId: 24,
      quantities: [5],
    });
    expect(result.quote?.camReady).toBe(false);
    expect(
      calls.some((call) => call.url.includes("upload") || call.url.endsWith("/projects")),
    ).toBe(false);
    service.close();
  });

  it("lists only account workspaces with a fallback label and never returns the bearer", async () => {
    const { service, calls } = setup();
    try {
      const response = await service.request({ action: "workspaces" });
      expect(response.ok).toBe(true);
      expect(response.workspaces).toEqual([
        { slug: "my-team", name: "My team" },
        { slug: "personal", name: "personal" },
      ]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("https://api.circuithub.com/v1/workspaces");
      expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${ACCESS}`);
      expect(JSON.stringify(response)).not.toContain(TOKEN);
    } finally {
      service.close();
    }
  });

  it("requires sign-in but keeps the refresh grant on a generic API rejection", async () => {
    const disconnected = setup({ initialToken: null });
    expect((await disconnected.service.request(input())).error).toMatch(/Sign in/);
    expect(disconnected.calls).toHaveLength(0);
    const expired = setup({ failAuth: true });
    const response = await expired.service.request(input());
    expect(response.account.connected).toBe(true);
    expect(response.error).toMatch(/access token/);
    expect(expired.stored()).toBe(TOKEN);
    const listExpired = setup({ failAuth: true });
    const listResponse = await listExpired.service.request({ action: "workspaces" });
    expect(listResponse.account.connected).toBe(true);
    expect(listResponse.error).toMatch(/access token/);
    expect(listExpired.stored()).toBe(TOKEN);
    listExpired.service.close();
    disconnected.service.close();
    expired.service.close();
  });

  it("does not clear a newly linked account after an older workspace request returns 401", async () => {
    const entered = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    let saved: string | null = TOKEN;
    const next = JSON.stringify({
      ...CREDENTIALS,
      accessToken: "cha_next_access",
      refreshToken: "chr_next_refresh",
    });
    const received = Promise.withResolvers<typeof CREDENTIALS>();
    const service = createCircuithubService({
      readSession: async () => saved,
      writeSession: async (token) => {
        saved = token;
        return true;
      },
      clearSession: async () => {
        saved = null;
      },
      openBrowser: async () => true,
      login: async () => ({
        url: "https://app.circuithub.com/oauth/authorize",
        credentials: received.promise,
        acceptCallback: () => {
          received.resolve(JSON.parse(next));
          return true;
        },
        close() {},
      }),
      fetch: async (url) => {
        if (String(url).endsWith("/revoke")) return new Response(null, { status: 200 });
        entered.resolve();
        return response.promise;
      },
    });
    try {
      const pending = service.request({ action: "workspaces" });
      await entered.promise;
      await service.request({ action: "logout" });
      await service.request({ action: "login" });
      const callback = new URL("http://127.0.0.1:1234/callback?code=for-fake-login");
      expect(
        (await service.request({ action: "complete_login", callbackUrl: callback.href })).ok,
      ).toBe(true);
      response.resolve(new Response("expired", { status: 401 }));
      const stale = await pending;
      expect(stale.ok).toBe(false);
      expect(stale.account).toMatchObject({ connected: true });
      expect(saved).toBe(next);
    } finally {
      service.close();
    }
  });

  it("rejects unsafe and incomplete projects before making any network request", async () => {
    const { service, calls } = setup();
    for (const request of [
      { ...input(), exportClassification: "" },
      { ...input(), projectId: 12, exportClassification: "arbitrary-code" },
      { ...input(), exportClassification: "arbitrary-code" },
      { ...input(), workspace: "https://other.example/" },
      { ...input(), files: [{ filename: "../board.kicad_pcb", content: "private" }] },
      { ...input(), files: input().files.slice(0, 2) },
      { ...input(), files: [...input().files, input().files[0]!] },
    ]) {
      expect((await service.request(request)).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
    expect(() => validateProject(input())).not.toThrow();
    service.close();
  });

  it("does not ask for prices when CircuitHub cannot import the design", async () => {
    const { service, calls } = setup({ importFailed: true });
    const failed = await service.request(input());
    expect(failed.error).toMatch(/could not import/);
    expect(failed.quote).toMatchObject({
      projectId: 12,
      revisionId: 24,
      quotes: [],
      pendingQuantities: [1, 5],
    });
    expect(calls.some((call) => call.url.endsWith("/quotes"))).toBe(false);
    service.close();
  });

  it("cancels an import and prevents concurrent quotes", async () => {
    const reachedImport = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const fake = async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/upload-sessions")
        return new Response(
          JSON.stringify({
            sessionId: "session-1",
            uploadUrls: input().files.map((f) => ({
              filename: f.filename,
              fileId: f.filename,
              size: 6,
              uploadUrl: `https://storage.example/${f.filename}`,
            })),
          }),
        );
      if (path.endsWith("/import"))
        return Response.json({
          project: { projectId: 12, revisionId: 24 },
          importQueued: true,
          assumptions: [],
        });
      if (path.endsWith("/status")) {
        reachedImport.resolve();
        await resume.promise;
        return new Response(JSON.stringify({ status: "importing" }));
      }
      if (init?.method === "PUT") return new Response(null);
      throw new Error("Unexpected API call");
    };
    const service = createCircuithubService({
      readSession: async () => TOKEN,
      writeSession: async () => true,
      clearSession: async () => {},
      openBrowser: async () => true,
      fetch: fake,
      pause: async (signal) => signal.throwIfAborted(),
    });
    const pending = service.request(input());
    await reachedImport.promise;
    expect((await service.request(input())).error).toMatch(/already running/);
    await service.request({ action: "cancel" });
    resume.resolve();
    const cancelled = await pending;
    expect(cancelled.error).toMatch(/cancelled/);
    expect(cancelled.quote).toMatchObject({
      projectId: 12,
      revisionId: 24,
      quotes: [],
      pendingQuantities: [1, 5],
    });
    expect((await service.request({ action: "status" })).account.progress).toBeNull();
    service.close();
  });

  it("does not save a late login callback after disconnect", async () => {
    const received = Promise.withResolvers<typeof CREDENTIALS>();
    let writes = 0;
    const service = createCircuithubService({
      readSession: async () => null,
      writeSession: async () => {
        writes++;
        return true;
      },
      clearSession: async () => {},
      openBrowser: async () => true,
      login: async () => ({
        url: "https://app.circuithub.com/oauth/authorize",
        credentials: received.promise,
        acceptCallback: () => false,
        close() {},
      }),
    });
    expect((await service.request({ action: "login" })).account.loginPending).toBe(true);
    await service.request({ action: "logout" });
    received.resolve(CREDENTIALS);
    expect((await service.request({ action: "status" })).account.connected).toBe(false);
    expect(writes).toBe(0);
    service.close();
  });

  it("only exposes valid CircuitHub checkout links", () => {
    expect(checkoutUrl("https://app.circuithub.com/checkout/123")).not.toBeNull();
    for (const url of [
      "javascript:alert(1)",
      "https://circuithub.com.evil.example/",
      "https://user:secret@circuithub.com/",
      "https://evil.example/",
    ])
      expect(checkoutUrl(url)).toBeNull();
  });
});

it("allows reading workspaces but blocks quoting with a read-only grant before uploading", async () => {
  const { service, calls } = setup({
    initialToken: JSON.stringify({ ...CREDENTIALS, scope: "read" }),
  });
  try {
    expect((await service.request({ action: "workspaces" })).ok).toBe(true);
    const count = calls.length;
    const quote = await service.request(input());
    expect(quote.error).toContain("Engineering");
    expect(quote.account.connected).toBe(true);
    expect(calls).toHaveLength(count);
  } finally {
    service.close();
  }
});

it("uses the chosen CircuitHub project title without renaming KiCad export files", async () => {
  const { service, calls } = setup();
  try {
    expect((await service.request({ ...input(), projectTitle: "Motor controller v2" })).ok).toBe(
      true,
    );
    const created = calls.find((call) => call.url.endsWith("/import"));
    expect(JSON.parse(String(created?.body))).toMatchObject({
      target: { tag: "new_project", contents: "Motor controller v2" },
    });
  } finally {
    service.close();
  }
});

it("identifies a duplicate project title so the UI can ask for another name", async () => {
  const { service } = setup({ duplicateName: true });
  try {
    const result = await service.request(input());
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("project_name_conflict");
  } finally {
    service.close();
  }
});

it("returns completed quantities and the uploaded revision after a later quantity fails, then refreshes without uploading", async () => {
  const { service, calls } = setup({ quoteFailure: 5 });
  try {
    const response = decodeResponse(await service.request({ ...input(), quantities: [1, 5, 10] }));
    expect(response.ok).toBe(false);
    expect(response.quote).toMatchObject({
      projectId: 12,
      revisionId: 24,
      requestedQuantities: [1, 5, 10],
      pendingQuantities: [5, 10],
      quotes: [{ quantity: 1 }],
    });
    const uploaded = calls.filter(
      (call) => call.method === "PUT" || call.url.endsWith("/import"),
    ).length;
    const retry = decodeResponse(
      await service.request({
        action: "refresh",
        projectId: 12,
        revisionId: 24,
        quantities: [5, 10],
      }),
    );
    expect(retry.ok).toBe(true);
    expect(retry.quote?.quotes.map((quote) => quote.quantity)).toEqual([5, 10]);
    expect(retry.quote?.pendingQuantities).toEqual([]);
    expect(
      calls.filter((call) => call.method === "PUT" || call.url.endsWith("/import")),
    ).toHaveLength(uploaded);
  } finally {
    service.close();
  }
});
it("returns an uploaded revision checkpoint before pricing any quantities", async () => {
  const { service, calls } = setup();
  try {
    const response = decodeResponse(
      await service.request({ ...input(), prepareOnly: true, quantities: [1, 5, 10] }),
    );
    expect(response.ok).toBe(true);
    expect(response.quote).toMatchObject({
      projectId: 12,
      revisionId: 24,
      quotes: [],
      requestedQuantities: [1, 5, 10],
      pendingQuantities: [1, 5, 10],
    });
    expect(calls.some((call) => call.url.endsWith("/v1/quotes"))).toBe(false);
  } finally {
    service.close();
  }
});
it("gives each of three quantity requests an independent six-minute budget", async () => {
  const budgets: number[] = [];
  let uploadDeadline: AbortController | undefined;
  const signals: AbortSignal[] = [];
  using _timeouts = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    budgets.push(ms);
    const controller = new AbortController();
    if (ms === 12 * 60_000) uploadDeadline = controller;
    const signal = controller.signal;
    signals.push(signal);
    return signal;
  });
  const { service } = setup({
    onQuote: ({ quantity, signal }) => {
      if (quantity === 5) uploadDeadline?.abort();
      signal?.throwIfAborted();
    },
  });
  try {
    const response = await service.request({ ...input(), quantities: [1, 5, 10] });
    expect(response.ok).toBe(true);
    expect(budgets.filter((ms) => ms === 6 * 60_000)).toHaveLength(3);
    expect(new Set(signals).size).toBe(signals.length);
  } finally {
    service.close();
  }
});
it("retains all completed prices even when the final BOM read fails", async () => {
  const { service } = setup({ bomFailure: true });
  try {
    const response = decodeResponse(await service.request(input()));
    expect(response.ok).toBe(false);
    expect(response.quote?.quotes.map((quote) => quote.quantity)).toEqual([1, 5]);
    expect(response.quote?.pendingQuantities).toEqual([]);
  } finally {
    service.close();
  }
});

it("uploads a new revision using the existing project's classification when none is provided", async () => {
  const { service, calls } = setup();
  try {
    const response = decodeResponse(
      await service.request({ ...input(), projectId: 12, exportClassification: "" }),
    );
    expect(response.ok).toBe(true);
    expect(JSON.parse(String(calls.find((call) => call.url.endsWith("/import"))?.body))).toEqual({
      target: { tag: "existing_project", contents: 12 },
    });
    expect(calls.some((call) => call.url.endsWith("/projects/12"))).toBe(true);
    expect(
      JSON.parse(
        String(calls.find((call) => new URL(call.url).pathname === "/v1/upload-sessions")?.body),
      ).exportClassification,
    ).toEqual({ tag: "EAR99" });
  } finally {
    service.close();
  }
});
it("requires an existing project's classification before sending any files", async () => {
  const { service, calls } = setup({ projectClassification: null });
  try {
    const response = await service.request({ ...input(), projectId: 12, exportClassification: "" });
    expect(response.error).toMatch(/classification/);
    expect(calls).toHaveLength(1);
  } finally {
    service.close();
  }
});
it.each(["ITAR_NOT_ACCEPTED", "ECCN_NOT_APPROVED"])(
  "does not change classification to bypass %s",
  async (code) => {
    const { service, calls } = setup({ sessionFailure: code });
    try {
      const response = await service.request({
        ...input(),
        exportClassification: code.startsWith("ITAR") ? "ITAR" : "3A001",
      });
      expect(response.error).toContain(code);
      expect(calls).toHaveLength(1);
      expect(response.quote).toBeNull();
    } finally {
      service.close();
    }
  },
);
it.each([
  { blockers: [{ tag: "Unfinished" }], code: "IMPORT_BLOCKED", retry: true },
  { blockers: [{ tag: "unfinished" }], code: "IMPORT_BLOCKED", retry: true },
  {
    blockers: [
      { tag: "unfinished" },
      { tag: "confirmations_missing", contents: [{ fileId: "drill-file", filename: "drill.drl" }] },
    ],
    code: "IMPORT_BLOCKED",
    retry: false,
  },
  {
    blockers: [
      { tag: "confirmations_missing", contents: [{ fileId: "drill-file", filename: "drill.drl" }] },
    ],
    code: "IMPORT_BLOCKED",
    retry: false,
  },
  { blockers: [{ tag: "unfinished" }], code: "OTHER_ERROR", retry: false },
  { blockers: [{ tag: "future_blocker" }], code: "IMPORT_BLOCKED", retry: false },
  {
    blockers: [{ tag: "Unfinished" }, { tag: "ConfirmationsMissing", contents: ["drill-file"] }],
    code: "IMPORT_BLOCKED",
    retry: false,
  },
  { blockers: [{ tag: "FabricationSourceUnconfirmed" }], code: "IMPORT_BLOCKED", retry: false },
  { blockers: [{ tag: "Unfinished" }], code: "OTHER_ERROR", retry: false },
])(
  "only repeats an import for the sole Unfinished blocker: $blockers $code",
  async ({ blockers, code, retry }) => {
    const { service, calls } = setup({
      importResponses: [
        Response.json({ code, blockers, error: "Import requires attention" }, { status: 409 }),
      ],
    });
    try {
      const response = await service.request(input());
      expect(response.ok).toBe(retry);
      const imports = calls.filter((call) => call.url.endsWith("/import"));
      expect(imports).toHaveLength(retry ? 2 : 1);
      expect(
        imports.every((call) => Object.keys(JSON.parse(String(call.body))).join() === "target"),
      ).toBe(true);
      if (!retry) {
        expect(response.quote).toBeNull();
        expect(calls.some((call) => call.url.endsWith("/quotes"))).toBe(false);
      }
    } finally {
      service.close();
    }
  },
);
it.each([true, false])(
  "reads the session after a lost import response without repeating the import (created=%s)",
  async (sessionImported) => {
    const { service, calls } = setup({
      sessionImported,
      importResponses: [new TypeError("Connection lost")],
    });
    try {
      const response = decodeResponse(await service.request(input()));
      expect(response.ok).toBe(sessionImported);
      expect(calls.filter((call) => call.url.endsWith("/import"))).toHaveLength(1);
      expect(calls.filter((call) => call.url.endsWith("/upload-sessions/session-1"))).toHaveLength(
        1,
      );
      if (sessionImported) expect(response.quote).toMatchObject({ projectId: 12, revisionId: 24 });
      else expect(response.quote).toBeNull();
    } finally {
      service.close();
    }
  },
);
it("recovers an imported revision after a server error and keeps import notes", async () => {
  const { service, calls } = setup({
    sessionImported: true,
    assumptions: [{ tag: "BomColumns", contents: ["MPN"] }],
    importResponses: [new Response(null, { status: 503 })],
  });
  try {
    const response = decodeResponse(await service.request(input()));
    expect(response.ok).toBe(true);
    expect(response.quote?.importAssumptions).toEqual(["BOM columns: MPN."]);
    expect(calls.filter((call) => call.url.endsWith("/import"))).toHaveLength(1);
  } finally {
    service.close();
  }
});
it.each(["new", "legacy", "dual"] as const)(
  "retains a created revision when import queuing fails without polling or pricing it (%s)",
  async (idShape) => {
    const { service, calls } = setup({ importQueued: false, idShape });
    try {
      const response = decodeResponse(await service.request(input()));
      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/could not queue.*Contact CircuitHub/);
      expect(response.quote).toMatchObject({
        projectId: 12,
        revisionId: 24,
        quotes: [],
        pendingQuantities: [1, 5],
      });
      expect(calls.some((call) => /\/(status|board|quotes)$/.test(call.url))).toBe(false);
    } finally {
      service.close();
    }
  },
);

it("keeps import notes readable for successful imports and unknown assumptions", async () => {
  const { service } = setup({
    assumptions: [
      { tag: "BomColumns", contents: ["MPN", "Manufacturer"] },
      { tag: "bom_columns", contents: ["MPN"] },
      "  CircuitHub used the default BOM variant.  ",
      { tag: "FutureAssumption", contents: { privateDetail: "machine data" } },
      { tag: "BomColumns", contents: [null] },
      null,
    ],
  });
  try {
    const response = decodeResponse(await service.request({ ...input(), prepareOnly: true }));
    expect(response.ok).toBe(true);
    expect(response.quote?.importAssumptions).toEqual([
      "BOM columns: MPN, Manufacturer.",
      "BOM columns: MPN.",
      "CircuitHub used the default BOM variant.",
      ...Array(3).fill(
        "CircuitHub applied an import assumption that this app does not recognize. Review the import in CircuitHub.",
      ),
    ]);
    expect(JSON.stringify(response.quote?.importAssumptions)).not.toContain("privateDetail");
  } finally {
    service.close();
  }
});

it.each(["new", "legacy", "dual"] as const)(
  "creates and quotes the same revision using %s upload-session IDs",
  async (idShape) => {
    const { service, calls } = setup({ idShape });
    try {
      const response = decodeResponse(await service.request(input()));
      expect(response.ok).toBe(true);
      expect(response.quote).toMatchObject({ projectId: 12, revisionId: 24 });
      expect(response.quote?.quotes.map((quote) => quote.quantity)).toEqual([1, 5]);
      expect(calls.filter((call) => call.url.endsWith("/import"))).toHaveLength(1);
      expect(
        calls
          .filter((call) => call.url.endsWith("/quotes"))
          .map((call) => JSON.parse(String(call.body))),
      ).toEqual([
        { revisionId: 24, quantity: 1 },
        { revisionId: 24, quantity: 5 },
      ]);
    } finally {
      service.close();
    }
  },
);

describe("CircuitHub pricing migration through the shared browser/native service", () => {
  const old = {
    manufacturingTotal: "774.450",
    manufacturingSubtotal: "1180.00",
    manufacturingUnitPrice: "77.45",
  };
  const current = { subtotal: "774.450", lineItemsTotal: "1180.00", unitPrice: "77.45" };
  it.each([old, current, { ...old, ...current }])(
    "preserves exact prices through refresh and serialization: %j",
    async (price) => {
      const { service, calls } = setup({ price, productType: "future_product" });
      try {
        const response = decodeResponse(
          await service.request({
            action: "refresh",
            projectId: 12,
            revisionId: 24,
            quantities: [5],
          }),
        );
        expect(response.ok).toBe(true);
        const saved = decodeResponse(JSON.parse(JSON.stringify(response)));
        expect(saved.quote?.revisionId).toBe(24);
        expect(saved.quote?.quotes[0]).toMatchObject({
          currency: "EUR",
          type: "future_product",
          offers: [
            {
              total: "774.450",
              unitPrice: "77.45",
              breakdown: { manufacturingSubtotal: "1180.00", lineItems: null, discounts: null },
            },
          ],
        });
        expect(calls.find((call) => call.url.endsWith("/quotes"))?.body).toBe(
          JSON.stringify({ revisionId: 24, quantity: 5 }),
        );
        expect(calls.some((call) => call.url.endsWith("/upload-urls"))).toBe(false);
      } finally {
        service.close();
      }
    },
  );
  it("preserves explicit zero and null fields over deprecated aliases", async () => {
    const { service } = setup({
      price: { ...old, subtotal: "0", unitPrice: null, lineItemsTotal: null, lineItems: null },
    });
    try {
      const response = decodeResponse(
        await service.request({
          action: "refresh",
          projectId: 12,
          revisionId: 24,
          quantities: [5],
        }),
      );
      expect(response.quote?.quotes[0]?.offers[0]).toMatchObject({
        total: "0",
        unitPrice: null,
        breakdown: { manufacturingSubtotal: null, lineItems: null },
      });
    } finally {
      service.close();
    }
  });
  it.each([
    {},
    ...[null, "", "oops", "NaN", "Infinity", "1e3", "-1", 0].map((subtotal) => ({
      ...old,
      subtotal,
    })),
  ])("rejects malformed or missing totals without saving invalid prices %j", async (price) => {
    const { service } = setup({ price });
    try {
      const response = decodeResponse(
        await service.request({
          action: "refresh",
          projectId: 12,
          revisionId: 24,
          quantities: [5],
        }),
      );
      expect(response.ok).toBe(false);
      expect(response.error).toContain("invalid offer subtotal");
      expect(response.quote).toMatchObject({
        revisionId: 24,
        quotes: [],
        pendingQuantities: [5],
      });
    } finally {
      service.close();
    }
  });
});
