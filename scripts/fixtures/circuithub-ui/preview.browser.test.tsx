// Copied into apps/web/tests/tscircuit only while capturing PR evidence.
import "../../src/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { CircuithubQuotePanel as Before } from "../../src/tscircuit/CircuithubQuotePanelBefore";
import { CircuithubQuotePanel as After } from "../../src/tscircuit/CircuithubQuotePanel";

const { requestBrowser } = vi.hoisted(() => ({ requestBrowser: vi.fn() }));
vi.mock(import("../../src/tscircuit/circuithubBrowser"), () => ({ requestCircuithubBrowser: requestBrowser }));

for (const version of ["before", "after"] as const) {
  it(`captures the ${version} CircuitHub quote layout`, async () => {
    const Panel = version === "before" ? Before : After;
    requestBrowser.mockImplementation(async (request) => ({
      ok: true,
      account: { connected: true, displayName: "Alex Chen", expiresAt: null, loginPending: false, persistent: false, progress: null, scope: "read design issues" },
      workspaces: request.action === "workspaces" ? [{ slug: "hardware-team", name: "Hardware team" }] : undefined,
      error: null,
      quote: request.action === "create" ? {
        projectId: 1284, revisionId: 3, camReady: true, unresolvedParts: [],
        quotes: [1, 5, 10].map((quantity) => ({
          id: quantity, quantity, currency: "USD", status: quantity === 10 ? "pending" : "complete", orderable: true, blockers: [],
          offers: [{ id: quantity, service: "Standard assembly", total: String(90 + quantity * 24), unitPrice: String((90 + quantity * 24) / quantity), ships: "Dec 16, 2026", checkoutUrl: "https://app.circuithub.com/" }],
        })),
      } : null,
    }));
    await page.viewport(1120, 1300);
    await using screen = await render(
      <main className={`bg-background p-6 text-foreground ${version === "before" ? "max-w-2xl" : "max-w-5xl"}`}>
        <h1 className="mb-1 text-xl font-semibold">{version === "before" ? "Order index.tsx" : "CircuitHub"}</h1>
        <p className="mb-6 text-sm text-muted-foreground">{version === "before" ? "" : "Manufacturing quotes · index.tsx"}</p>
        {version === "before" ? <ul className="rounded-xl border"><Panel projectName="board" run={1} circuitJsonText={null} ready files={async () => ({})} /></ul> : <Panel projectName="board" run={1} circuitJsonText={null} ready files={async () => ({})} />}
      </main>, { router: false },
    );
    if (version === "before") await screen.getByRole("button", { name: /Connect CircuitHub/ }).click();
    await screen.getByRole("button", { name: "Get quote", exact: true }).click();
    await page.getByRole("textbox", { name: "CircuitHub project name" }).fill("Motor controller v2");
    await page.getByRole("button", { name: "Create project and get quote" }).click();
    await expect.element(screen.getByRole("button", { name: "Refresh prices" })).toBeVisible();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await page.screenshot({ element: screen.container, path: `__screenshots__/circuithub-ui/${version}-wide.png` });
    if (version === "after") {
      await page.viewport(420, 2200);
      await page.screenshot({ element: screen.container, path: "__screenshots__/circuithub-ui/after-narrow.png" });
    }
  });
}
