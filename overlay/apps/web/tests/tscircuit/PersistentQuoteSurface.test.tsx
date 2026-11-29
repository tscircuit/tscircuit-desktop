// @vitest-environment jsdom
// oxlint-disable-next-line t3code/require-disposable-render -- test/render.tsx imports browser-only APIs; this offline jsdom test owns and unmounts every root in afterEach
import { act } from "react";
// oxlint-disable-next-line t3code/require-disposable-render -- test/render.tsx requires a browser runner; afterEach unmounts every jsdom root explicitly
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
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
        offers: [
          {
            id: 1,
            service: "Standard",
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

const roots: ReturnType<typeof createRoot>[] = [];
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
          </PersistentQuoteSurface>,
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
