// Copied into apps/web/tests/tscircuit only while capturing PR evidence.
import "~/index.css";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { useRightPanelStore } from "~/rightPanelStore";
import Before from "../../src/tscircuit/CircuitPanelBefore";
import After from "../../src/tscircuit/CircuitPanel";

vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({
  loadProjectFsMap: async () => ({
    fsMap: { "index.tsx": "export default () => <board />" },
    hashedFiles: null, truncated: false,
  }),
  pickEntryFile: () => "index.tsx",
  readBuiltCircuitJson: async () => null,
  readWorkspacePreviewFile: async () => null,
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({ src: "about:blank", sandbox: "allow-same-origin", targetOrigin: "*" }),
}));

for (const version of ["before", "after"] as const) {
  it(`captures the ${version} toolbar tooltip`, async () => {
    const Panel = version === "before" ? Before : After;
    const threadRef = { environmentId: "test", threadId: version } as ScopedThreadRef;
    useRightPanelStore.getState().openFile(threadRef, "index.tsx");
    await page.viewport(680, 480);
    const originalTheme = document.documentElement.className;
    document.documentElement.classList.add("dark");
    try {
      const container = document.createElement("div");
      Object.assign(container.style, { display: "flex", width: "680px", height: "140px" });
      // The viewer toolbar needs no route or live provider connection.
      await using screen = await render(<Panel environmentId={threadRef.environmentId}
        cwd="/test" relativePath="index.tsx" visible workspaceMutationId={null}
        composerDraftTarget={threadRef} threadRef={threadRef} />, { container, router: false });
      await vi.waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(1));
      const frame = container.querySelector("iframe")!;
      const send = (data: unknown) => window.dispatchEvent(new MessageEvent("message", {
        source: frame.contentWindow, data,
      }));
      await act(() => send({ runframe_type: "runframe_ready_to_receive",
        runframe_capabilities: ["show_header", "active_tab", "render_events"] }));
      await act(() => send({ runframe_type: "runframe_event", runframe_event: {
        type: "render_finished", circuit_json_element_counts: { pcb_board: 1 },
      } }));
      await act(() => send({ runframe_type: "runframe_event", runframe_event: {
        type: "run_completed", has_execution_error: false,
      } }));
      await screen.getByRole("button", { name: "PCB", exact: true }).click();
      await page.getByTestId("timeline-tooltip-trigger").hover();
      const tooltip = page.getByText(version === "before"
        ? "Available after this view has two different completed builds."
        : "Timeline requires at least two different builds", { exact: true });
      await expect.element(tooltip).toBeVisible();
      await page.screenshot({ path: `__screenshots__/toolbar-tooltips/${version}.png` });
    } finally {
      document.documentElement.className = originalTheme;
    }
  });
}
