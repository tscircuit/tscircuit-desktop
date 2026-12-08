import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { render } from "../../test/render";
import Before from "../../src/tscircuit/OrderPanelBefore";
import After from "../../src/tscircuit/OrderPanel";

const fixture = vi.hoisted(() => ({ request: vi.fn(), circuit: JSON.stringify([
  { type: "pcb_board", width: 30, height: 20, num_layers: 2 }, { type: "pcb_component" },
]) }));
vi.mock(import("../../src/tscircuit/useProjectFiles"), () => ({ useProjectFiles: () => ({
  status: "ready", revision: null, project: { fsMap: { "index.tsx": "export default () => null" }, hashedFiles: null, truncated: false },
}) }));
vi.mock(import("../../src/tscircuit/CircuitPanel"), async (original) => ({
  ...(await original()), useBuiltCircuit: () => ({ status: "current", files: {
    fsMap: { "board.circuit.json": fixture.circuit }, mainComponentPath: "board.circuit.json",
  } }),
}));
vi.mock(import("../../src/tscircuit/useRunFrameController"), () => ({
  useRunFrameController: () => ({ frameRef: { current: null }, frame: { src: "about:blank", sandbox: "allow-scripts" }, status: "ready", request: fixture.request }),
}));

for (const version of ["before", "after"] as const) {
  it(`captures ${version} manufacturing estimates`, async () => {
    fixture.request.mockImplementation(async (request: { kind: string }) => request.kind === "jlcpcb_quote" ? {
      quote: { order: { quantity: 5, assembledQuantity: 5 },
        excluded_designators: ["U1"], destination_note: "Shipping and taxes assume delivery to the United States.",
        summary: { rows: [
          { label: "PCB fabrication", total: 4.05 }, { label: "Parts", total: 12.55 },
          { label: "Assembly", total: 28.73 }, { label: "Shipping and tax", total: 27.89 },
        ], grandTotal: { total: 73.22 } } },
    } : { calibrated_on: "2026-12-01", estimate: { quantity: 5, notes: [],
      offers: [
        ["us", "priority_express", 2, 4, 220], ["us", "priority", 4, 7, 190],
        ["us", "standard", 7, 10, 170], ["us", "flexible", 10, 15, 150],
        ["overseas", "priority", 8, 12, 160], ["overseas", "standard", 15, 20, 125],
        ["overseas", "flexible", 20, 30, 110],
      ].map(([fab, service, min, max, total]) => ({ fab, service, leadTimeDays: [min, max],
        boards: Number(total) * 0.4, parts: 10, assembly: Number(total) * 0.6 - 10, total, perBoard: Number(total) / 5 })),
      gridProto: { eligible: true, reasons: [], boards: 44, parts: 10, assembly: 61, total: 115, perBoard: 23 },
    } });
    const Panel = version === "before" ? Before : After;
    await page.viewport(800, 1250);
    // This capture checks the Order UI with deterministic prices and no live account.
    await using screen = await render(<div className="flex h-[1200px] w-[800px] bg-background text-foreground">
      <Panel environmentId={"test" as EnvironmentId} cwd="/demo" visible workspaceMutationId={null}
        threadRef={{ environmentId: "test", threadId: version } as ScopedThreadRef} />
    </div>, { router: false });
    await expect.element(screen.getByRole("button", { name: /JLCPCB.*\$/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /CircuitHub.*5 assembled.*\$/ })).toBeVisible();
    await page.screenshot({ element: screen.container, path: `__screenshots__/order-estimates-ui/${version}-collapsed.png` });
    await screen.getByRole("button", { name: /CircuitHub.*5 assembled/ }).click();
    await page.screenshot({ element: screen.container, path: `__screenshots__/order-estimates-ui/${version}-expanded.png` });
    if (version === "after") {
      await screen.rerender(<div className="flex h-[1200px] w-[800px] bg-background text-foreground">
        <After mode="circuithub-estimate" environmentId={"test" as EnvironmentId} cwd="/demo" visible workspaceMutationId={null}
          threadRef={{ environmentId: "test", threadId: version } as ScopedThreadRef} />
      </div>);
      await expect.element(screen.getByRole("heading", { name: "CircuitHub estimate", exact: true })).toBeVisible();
      await page.screenshot({ element: screen.container, path: "__screenshots__/order-estimates-ui/after-details.png" });
      await page.viewport(420, 1000);
      await screen.rerender(<div className="flex h-[1000px] w-[420px] bg-background text-foreground">
        <After mode="circuithub-estimate" environmentId={"test" as EnvironmentId} cwd="/demo" visible workspaceMutationId={null}
          threadRef={{ environmentId: "test", threadId: version } as ScopedThreadRef} />
      </div>);
      await page.screenshot({ element: screen.container, path: "__screenshots__/order-estimates-ui/after-details-narrow.png" });
    }
  });
}
