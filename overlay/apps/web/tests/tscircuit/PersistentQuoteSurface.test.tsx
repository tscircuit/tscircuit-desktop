// @vitest-environment jsdom
// oxlint-disable-next-line t3code/require-disposable-render -- test/render.tsx imports browser-only APIs; this offline jsdom test owns and unmounts every root in afterEach
import { act } from "react";
// oxlint-disable-next-line t3code/require-disposable-render -- test/render.tsx requires a browser runner; afterEach unmounts every jsdom root explicitly
import { createRoot } from "react-dom/client";
import { getTranslationsSnapshot, GTProvider } from "gt-react";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { initializeI18n } from "../../src/i18n/initializeI18n";
import type { CircuithubResponse, DesktopBridge } from "@t3tools/contracts";
import { CircuithubQuotePanel } from "../../src/tscircuit/CircuithubQuotePanel";
import { PersistentQuoteSurface } from "../../src/tscircuit/PersistentQuoteSurface";
import type { RightPanelSurface } from "../../src/rightPanelStore";
import type { OrderFileContents } from "../../src/tscircuit/orderFiles";

const { requestBrowser } = vi.hoisted(() => ({ requestBrowser: vi.fn() }));
vi.mock(import("../../src/tscircuit/circuithubBrowser"), () => ({
  requestCircuithubBrowser: requestBrowser,
}));

const account = {
  connected: true,
  displayName: "Test engineer",
  expiresAt: null,
  loginPending: false,
  persistent: false,
  progress: null,
  scope: "read design issues",
};
const response: CircuithubResponse = { ok: true, account, quote: null, error: null };
const quote: CircuithubResponse = {
  ...response,
  quote: {
    projectId: 12,
    revisionId: 24,
    camReady: true,
    unresolvedParts: [],
    quotes: [
      {
        id: 1,
        quantity: 1,
        currency: "USD",
        status: "ready",
        orderable: true,
        blockers: [],
        revisionNumber: 3,
        state: "current",
        type: "assembled",
        locked: false,
        createdAt: "2026-11-29T12:00:00Z",
        expiresAt: "2099-11-29T13:00:00Z",
        promotions: [
          {
            type: "grid_proto",
            quantity: 1,
            status: "requires_changes",
            summary: "Change the design to qualify",
            designFeedbackId: "grid_proto",
          },
        ],
        designFeedback: [
          {
            id: "grid_proto",
            type: "grid_proto",
            summary: "Use thinner boards",
            reasons: ["Change thickness to 1.6mm"],
            potential: null,
            docsUrl: "https://api.circuithub.com/docs/guides/design-feedback",
          },
        ],
        offers: [
          {
            id: 1,
            service: "priority",
            fabricationCountry: "US",
            assemblyLine: "us_grid",
            shipDate: { earliest: "2026-12-08", latest: "2026-12-10" },
            breakdown: {
              lineItems: [
                { type: "boards", label: "Boards", amount: "100" },
                { type: "future", label: "Special handling", amount: "45" },
              ],
              manufacturingSubtotal: "145",
              discounts: [{ type: "account", code: null, label: "Your pricing", amount: "20" }],
              excludes: ["shipping", "tax"],
            },
            total: "125",
            unitPrice: "125",
            ships: null,
            checkoutUrl: "https://app.circuithub.com/quote/1",
          },
        ],
      },
    ],
  },
};
const circuitHub: RightPanelSurface = { id: "circuithub", kind: "circuithub" };
const circuit: RightPanelSurface = { id: "circuit", kind: "circuit" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function selectQuoteOption(options: {
  container: HTMLElement;
  label: string;
  value: string;
}) {
  const { container, label, value } = options;
  const trigger = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="combobox"]'),
  ).find((node) => node.getAttribute("aria-label") === label);
  expect(trigger).toBeDefined();
  await act(async () => trigger!.click());
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (node) => node.textContent?.trim() === value,
  );
  expect(option).toBeDefined();
  await act(async () => option!.click());
}

const roots: ReturnType<typeof createRoot>[] = [];
beforeAll(async () => {
  initializeI18n();
  await getTranslationsSnapshot("en");
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(() => root.unmount());
  document.body.replaceChildren();
  Reflect.deleteProperty(window, "desktopBridge");
  window.localStorage.clear();
  requestBrowser.mockReset();
});

it.each([
  { mode: "browser", fails: false },
  { mode: "native", fails: false },
  { mode: "browser", fails: true },
  { mode: "native", fails: true },
])(
  "keeps preparation and the eventual result through tab switches ($mode, failure=$fails)",
  async ({ mode, fails }) => {
    const files = deferred<OrderFileContents>();
    const upload = deferred<CircuithubResponse>();
    const prepareFiles = vi.fn(() => files.promise);
    const api = vi.fn(async (request) => {
      if (request.action === "create") return upload.promise;
      if (request.action === "workspaces")
        return {
          ...response,
          workspaces: [{ slug: "test-team", name: "Test team" }],
        };
      return response;
    });
    if (mode === "native")
      Object.defineProperty(window, "desktopBridge", {
        configurable: true,
        value: { circuithub: api } as unknown as DesktopBridge,
      });
    else requestBrowser.mockImplementation(api);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const render = async (
      active: RightPanelSurface,
      surfaces = [circuitHub, circuit],
      scope = "thread-a",
    ) => {
      await act(async () =>
        root.render(
          <GTProvider locale="en" translations={{}}>
            <PersistentQuoteSurface surface={active} surfaces={surfaces} scopeKey={scope} visible>
              {(surface, visible) =>
                surface.kind === "circuithub" ? (
                  <CircuithubQuotePanel
                    projectName="board"
                    run={1}
                    circuitJsonText={null}
                    ready
                    files={prepareFiles}
                    visible={visible}
                  />
                ) : (
                  <p>Circuit viewer</p>
                )
              }
            </PersistentQuoteSurface>
          </GTProvider>,
        ),
      );
    };
    const button = (text: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent === text,
      )!;
    await render(circuitHub);
    await act(async () => {
      const projectId = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        projectId,
        "12",
      );
      projectId.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await selectQuoteOption({ container, label: "Board quantity", value: "1" });
    await selectQuoteOption({ container, label: "Export classification", value: "EAR99" });
    expect(button("Quote new revision").disabled).toBe(false);
    await act(async () => button("Quote new revision").click());
    expect(prepareFiles).toHaveBeenCalledTimes(1);
    const panel = container.querySelector('section[aria-label="CircuitHub manufacturing"]');

    // Leave while generating KiCad files; the same UI and viewer owner stay mounted.
    await render(circuit);
    expect(panel?.closest("[hidden]")).not.toBeNull();
    await act(async () => files.resolve({ "board.kicad_pcb": "pcb" }));
    expect(api.mock.calls.filter(([request]) => request.action === "create")).toHaveLength(1);
    await render(circuitHub);
    expect(container.querySelector('section[aria-label="CircuitHub manufacturing"]')).toBe(panel);
    expect(button("Quote new revision").disabled).toBe(true);

    // Leave again while uploading/quoting; the eventual response must still populate the table.
    await render(circuit);
    await act(async () =>
      upload.resolve(
        fails
          ? { ...response, ok: false, error: "CircuitHub could not process this design" }
          : quote,
      ),
    );
    await render(circuitHub);
    if (fails) {
      expect(container.textContent).toContain("CircuitHub could not process this design");
    } else {
      expect(container.textContent).toContain("Project 12 · revision 24");
      expect(container.textContent).toContain("$125.00");
      expect(container.textContent).toContain("Prices ready");
      expect(container.textContent).toContain("United States");
      expect(container.textContent).toContain("us_grid");
      expect(container.textContent).toContain("2026-12-08 – 2026-12-10");
      const details = container.querySelector<HTMLDetailsElement>(
        'details[aria-label="Quote 1 details"]',
      )!;
      await act(async () => details.querySelector("summary")!.click());
      expect(details.open).toBe(true);
      expect(details.textContent).toContain("Special handling");
      expect(details.textContent).toContain("Your pricing");
      expect(details.textContent).toContain("−$20.00");
      expect(details.textContent).toContain("2099-11-29T13:00:00Z");
      expect(details.textContent).toContain("Change thickness to 1.6mm");
      expect(details.textContent).toContain("shipping, tax");
    }
    expect(button("Quote new revision").disabled).toBe(false);
    expect(prepareFiles).toHaveBeenCalledTimes(1);
    expect(api.mock.calls.some(([request]) => request.action === "cancel")).toBe(false);

    // Closing the tab or changing thread must not show another board's old quote.
    await render(circuitHub, [circuitHub, circuit], "thread-b");
    expect(container.querySelector('section[aria-label="CircuitHub manufacturing"]')).not.toBe(
      panel,
    );
    expect(container.textContent).not.toContain("Project 12 · revision 24");
    expect(container.textContent).not.toContain("CircuitHub could not process this design");
    await render(circuit, [circuit], "thread-b");
    expect(container.querySelector('section[aria-label="CircuitHub manufacturing"]')).toBeNull();
  },
);

it.each(["browser", "native"])(
  "restores project history after remount and refreshes the saved revision without uploading (%s)",
  async (mode) => {
    const records: import("../../src/tscircuit/quoteHistory").SavedQuote[] = [];
    let failSave = mode === "browser";
    const history = {
      load: vi.fn(async () => JSON.parse(JSON.stringify(records))),
      save: vi.fn(async (record: import("../../src/tscircuit/quoteHistory").SavedQuote) => {
        if (failSave) {
          failSave = false;
          throw new Error("Read-only project");
        }
        records.unshift(JSON.parse(JSON.stringify(record)));
      }),
    };
    let uploads = 0;
    const api = vi.fn(async (request) => {
      if (request.action === "workspaces")
        return { ...response, workspaces: [{ slug: "test-team", name: "Test team" }] };
      if (request.action === "create")
        return ++uploads === 1
          ? quote
          : {
              ...quote,
              quote: {
                ...quote.quote!,
                revisionId: 25,
                quotes: quote.quote!.quotes.map((entry) => ({ ...entry, id: 3 })),
              },
            };
      if (request.action === "refresh")
        return {
          ...quote,
          quote: {
            ...quote.quote!,
            quotes: quote.quote!.quotes.map((entry) => ({
              ...entry,
              id: 2,
              offers: entry.offers.map((offer) => ({
                ...offer,
                // Normalized new API fields retain the existing persisted shape.
                total: "87.650",
                unitPrice: null,
                breakdown: {
                  lineItems: null,
                  manufacturingSubtotal: "100.00",
                  discounts: null,
                  excludes: ["shipping", "tax"],
                },
              })),
            })),
          },
        };
      return response;
    });
    if (mode === "native")
      Object.defineProperty(window, "desktopBridge", {
        configurable: true,
        value: { circuithub: api } as unknown as DesktopBridge,
      });
    else requestBrowser.mockImplementation(api);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const prepare = vi.fn(async () => ({ "board.kicad_pcb": "pcb" }));
    const renderPanel = (sourceHash: string) =>
      root.render(
        <GTProvider locale="en" translations={{}}>
          <CircuithubQuotePanel
            projectName="board"
            sourceFile="index.tsx"
            sourceHash={sourceHash}
            history={history}
            ready
            run={1}
            circuitJsonText={null}
            files={prepare}
          />
        </GTProvider>,
      );
    const button = (text: string) =>
      Array.from(container.querySelectorAll("button")).find((node) => node.textContent === text)!;
    await act(async () => renderPanel("hash-a"));
    await act(async () => {
      const projectId = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        projectId,
        "12",
      );
      projectId.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await selectQuoteOption({ container, label: "Board quantity", value: "1" });
    await selectQuoteOption({ container, label: "Export classification", value: "EAR99" });
    await act(async () => button("Quote new revision").click());
    if (mode === "browser") {
      expect(container.textContent).toContain("Read-only project");
      expect(container.textContent).toContain("Project 12 · revision 24");
      await act(async () => button("Retry saving quote").click());
    }
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      sourceHash: "hash-a",
      result: { projectId: 12, revisionId: 24 },
    });
    await act(async () => root.render(null));
    await act(async () => renderPanel("hash-b"));
    expect(container.textContent).toContain("Project 12 · revision 24");
    expect(container.textContent).toContain("Design changed.");
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.value).toBe(
      "12",
    );
    await act(async () => button("Refresh prices").click());
    expect(api).toHaveBeenCalledWith({
      action: "refresh",
      projectId: 12,
      revisionId: 24,
      quantities: [1],
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(2);
    expect(records[0]?.sourceHash).toBe("hash-a");
    expect(records[0]?.result.quotes[0]?.id).toBe(2);
    expect(records[0]?.result.quotes[0]?.offers[0]).toMatchObject({
      total: "87.650",
      unitPrice: null,
      breakdown: { manufacturingSubtotal: "100.00" },
    });
    expect(container.textContent).toContain("$87.65");
    expect(records[1]?.result.quotes[0]?.offers[0]?.total).toBe("125");
    expect(records[1]?.result.quotes[0]?.id).toBe(1);
    expect(container.textContent).toContain("Design changed.");
    await act(async () => button("Quote new revision").click());
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({ sourceHash: "hash-b", result: { revisionId: 25 } });
    expect(records[1]?.result.revisionId).toBe(24);
    expect(container.textContent).toContain("Project 12 · revision 25");
    expect(records[0]?.result.quotes[0]?.offers[0]?.total).toBe("125");
    expect(records[1]?.result.quotes[0]?.offers[0]?.total).toBe("87.650");
    expect(container.textContent).not.toContain("Design changed.");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Saved quotes"]')!
        .click(),
    );
    const oldQuote = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (node) => node.textContent?.includes("Revision 24"),
    );
    expect(oldQuote).toBeDefined();
    await act(async () => oldQuote!.click());
    expect(container.textContent).toContain("Project 12 · revision 24");
    expect(container.textContent).toContain("Design changed.");
  },
);

it.each(["browser", "native"])(
  "saves the uploaded revision and partial quantities, then resumes after reload without another upload (%s)",
  async (mode) => {
    const records: import("../../src/tscircuit/quoteHistory").SavedQuote[] = [];
    const history = {
      load: async () => [...records],
      save: async (record: import("../../src/tscircuit/quoteHistory").SavedQuote) => {
        records.unshift(record);
      },
    };
    const checkpoint = {
      ...quote.quote!,
      quotes: [],
      requestedQuantities: [1],
      pendingQuantities: [1],
    };
    let failed = false;
    const api = vi.fn(async (request) => {
      if (request.action === "workspaces")
        return { ...response, workspaces: [{ slug: "test-team", name: "Test team" }] };
      if (request.action === "create") {
        expect(request.prepareOnly).toBe(true);
        return { ...response, quote: checkpoint };
      }
      if (request.action === "refresh") {
        // The project/revision checkpoint must already be durable before a price request starts.
        expect(records[0]?.result.revisionId).toBe(24);
        const quantity = request.quantities[0];
        expect(request.quantities).toHaveLength(1);
        if (quantity === 5 && !failed) {
          failed = true;
          return {
            ...response,
            ok: false,
            error: "Quantity 5 timed out",
            quote: {
              ...checkpoint,
              requestedQuantities: [5],
              pendingQuantities: [5],
              recoveryError: "Quantity 5 timed out",
            },
          };
        }
        return {
          ...response,
          quote: {
            ...checkpoint,
            pendingQuantities: [],
            requestedQuantities: [quantity],
            quotes: quote.quote!.quotes.map((item) => ({ ...item, id: quantity, quantity })),
          },
        };
      }
      return response;
    });
    if (mode === "native")
      Object.defineProperty(window, "desktopBridge", {
        configurable: true,
        value: { circuithub: api } as unknown as DesktopBridge,
      });
    else requestBrowser.mockImplementation(api);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    const files = vi.fn(async () => ({
      "board.kicad_pcb": "pcb",
      "board.kicad_sch": "sch",
      "board.kicad_pro": "pro",
    }));
    const mount = () =>
      root.render(
        <GTProvider locale="en" translations={{}}>
          <CircuithubQuotePanel
            projectName="board"
            sourceFile="index.tsx"
            sourceHash="same-design"
            run={1}
            circuitJsonText={null}
            history={history}
            ready
            files={files}
          />
        </GTProvider>,
      );
    const button = (text: string) =>
      Array.from(container.querySelectorAll("button")).find((node) => node.textContent === text)!;
    await act(async () => mount());
    await act(async () => {
      const projectId = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        projectId,
        "12",
      );
      projectId.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await selectQuoteOption({ container, label: "Board quantity", value: "1" });
    await selectQuoteOption({ container, label: "Export classification", value: "EAR99" });
    await act(async () => button("Quote new revision").click());
    await selectQuoteOption({ container, label: "Board quantity", value: "5" });
    await act(async () => button("Refresh prices").click());
    expect(container.textContent).toContain("Quantity 5 timed out");
    expect(records[0]?.result.quotes.map((item) => item.quantity)).toEqual([1]);
    expect(records[0]?.result.pendingQuantities).toEqual([5]);
    expect(
      api.mock.calls
        .filter(([request]) => request.action === "refresh")
        .map(([request]) => request.quantities),
    ).toEqual([[1], [5]]);
    await act(async () => root.render(null));
    await act(async () => mount());
    expect(container.textContent).toContain("Saved revision 24");
    expect(
      container.querySelector('[role="combobox"][aria-label="Board quantity"]')?.textContent,
    ).toBe("5");
    await act(async () => button("Refresh prices").click());
    expect(records[0]?.result.quotes.map((item) => item.quantity)).toEqual([1, 5]);
    await selectQuoteOption({ container, label: "Board quantity", value: "10" });
    await act(async () => button("Refresh prices").click());
    expect(records[0]?.result.quotes.map((item) => item.quantity)).toEqual([1, 5, 10]);
    expect(records[0]?.result.pendingQuantities).toEqual([]);
    expect(api.mock.calls.filter(([request]) => request.action === "create")).toHaveLength(1);
    expect(files).toHaveBeenCalledTimes(1);
  },
);
