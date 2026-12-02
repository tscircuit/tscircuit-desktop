import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import PlacementPanel from "../../src/tscircuit/PlacementPanel";
import type { PlacementSurface } from "../../src/tscircuit/placementSurface";
import { render } from "../../test/render";

const surface: PlacementSurface = {
  kind: "placement",
  id: "placement:test:index.tsx",
  workspaceRoot: "/test",
  relativePath: "index.tsx",
  canUsePrompt: true,
  circuitJson: [
    {
      type: "pcb_board",
      pcb_board_id: "board",
      center: { x: 0, y: 0 },
      width: 40,
      height: 30,
      thickness: 1.6,
      num_layers: 2,
      material: "fr4",
    },
  ],
};

it("keeps Placement tool dialogs within a resizable viewer and leaves chat interactive", async () => {
  // This test embeds the real editor beside a focusable Desktop control.
  await using screen = await render(
    <div className="grid h-dvh grid-cols-[2fr_3fr] gap-4 p-4 pt-16">
      <label>
        Chat draft
        <textarea />
      </label>
      <section className="flex min-h-0 min-w-0 flex-col">
        <PlacementPanel
          surface={surface}
          composerDraftTarget={
            { environmentId: "test", threadId: "placement" } as ComposerThreadTarget
          }
        />
      </section>
    </div>,
    { router: false },
  );
  const more = screen.getByRole("button", { name: "More placement tools" });
  const dialog = screen.getByRole("dialog");
  const viewer = screen.container.querySelector<HTMLElement>("[data-desktop-placement-viewer]")!;

  for (const tool of ["Find component", "Edit board…", "Controls and shortcuts"]) {
    await page.viewport(1080, 620);
    await more.click();
    await page.getByRole("menuitem", { name: tool, exact: true }).click();
    await expect.element(dialog).toBeVisible();
    if (tool === "Find component") {
      await expect.element(dialog.getByRole("searchbox")).toHaveFocus();
    }
    for (const [width, height] of [
      [1080, 620],
      [640, 370],
    ] as const) {
      await page.viewport(width, height);
      const pane = viewer.getBoundingClientRect();
      const box = dialog.element().getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(pane.left);
      expect(box.right).toBeLessThanOrEqual(pane.right);
      expect(box.top).toBeGreaterThanOrEqual(pane.top);
      expect(box.bottom).toBeLessThanOrEqual(pane.bottom);
      expect(box.left + box.right).toBeCloseTo(pane.left + pane.right, 0);
      expect(box.top + box.bottom).toBeCloseTo(pane.top + pane.bottom, 0);
    }
    const chat = screen.getByRole("textbox", { name: "Chat draft" });
    await chat.click();
    await expect.element(chat).toHaveFocus();
    await expect.element(dialog).not.toBeInTheDocument();
  }

  const canvas = screen.getByLabelText("Interactive PCB placement viewport");
  (canvas.element() as HTMLElement).focus();
  await userEvent.keyboard("p");
  await expect.element(dialog.getByRole("searchbox")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(canvas).toHaveFocus();
});
