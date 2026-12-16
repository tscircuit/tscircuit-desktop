import "~/index.css";
import type { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import { BuildTimeline } from "../../src/tscircuit/BuildTimeline";

// Use the bundled viewer and its real postMessage/render lifecycle.
it.each(["pcb", "schematic"] as const)(
  "plays a long %s history with the bundled viewer",
  async (screen) => {
    const circuit = (index: number) =>
      JSON.stringify([
        {
          type: "pcb_board",
          pcb_board_id: "board",
          center: { x: 0, y: 0 },
          width: 10 + index,
          height: 10,
          thickness: 1.4,
          num_layers: 2,
        },
        {
          type: "schematic_group",
          schematic_group_id: "group",
          center: { x: 0, y: 0 },
          width: 10,
          height: 10,
          is_subcircuit: true,
        },
        {
          type: "schematic_component",
          schematic_component_id: "resistor",
          source_component_id: "source",
          schematic_group_id: "group",
          center: { x: index / 10, y: 0 },
          rotation: 0,
          size: { width: 1, height: 0.5 },
          symbol_name: "boxresistor_right",
        },
        {
          type: "source_component",
          source_component_id: "source",
          ftype: "simple_resistor",
          name: "R1",
          resistance: 1000,
        },
        {
          type: "schematic_component",
          schematic_component_id: "anchor",
          source_component_id: "anchor-source",
          schematic_group_id: "group",
          center: { x: -3, y: 0 },
          rotation: 0,
          size: { width: 1, height: 0.5 },
          symbol_name: "boxresistor_right",
        },
        {
          type: "source_component",
          source_component_id: "anchor-source",
          ftype: "simple_resistor",
          name: "R2",
          resistance: 2000,
        },
      ]);
    const steps = Array.from({ length: 24 }, (_, index) => ({
      id: "playback:" + index,
      at: index * 1000,
      fingerprints: { pcb: String(index), schematic: String(index) },
      text: circuit(index),
    }));
    await using rendered = await render(
      <div className="relative h-[600px] w-[900px]">
        <BuildTimeline
          id="real-history"
          open
          cwd="/playback"
          environmentId={"test" as EnvironmentId}
          steps={steps}
          screen={screen}
        />
      </div>,
      { router: false },
    );
    const slider = rendered
      .getByRole("slider", { name: "Scrub builds" })
      .element() as HTMLInputElement;
    expect(rendered.container.querySelector('[data-build-id="playback:23"]')).not.toBeNull();
    const seenFrames = new Set<HTMLIFrameElement>();
    for (const index of [22, 21, 12, 0, 18, 3, 23, 5, 22, 0]) {
      await act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          slider,
          String(index),
        );
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await vi.waitFor(
        () => {
          const visible = rendered.container.querySelector<HTMLElement>(
            "[data-build-id]:not([inert])",
          );
          expect(visible?.dataset.buildId).toBe("playback:" + index);
          expect(visible?.dataset.previewStatus).toBe("ready");
        },
        { timeout: 30_000 },
      );
      const frames = rendered.container.querySelectorAll<HTMLIFrameElement>(
        'iframe[title="Saved build preview"]',
      );
      expect(frames.length).toBeLessThanOrEqual(2);
      for (const frame of frames) seenFrames.add(frame);
    }
    expect(seenFrames.size).toBe(2);
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        slider,
        "22.6",
      );
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => slider.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
    const visible = () =>
      rendered.container.querySelector<HTMLElement>("[data-build-id]:not([inert])");
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:23"));
    const next = { ...steps[23]!, id: "playback:24", at: 24000, text: circuit(30) };
    await rendered.rerender(
      <div className="relative h-[600px] w-[900px]">
        <BuildTimeline
          id="real-history"
          open
          cwd="/playback"
          environmentId={"test" as EnvironmentId}
          steps={[...steps, next]}
          screen={screen}
        />
      </div>,
    );
    expect(visible()?.dataset.buildId).toBe("playback:23");
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:24"));
    await expect.element(rendered.getByRole("slider")).toHaveAttribute("aria-valuetext", "Live");
    await rendered.rerender(
      <div className="relative h-[600px] w-[900px]">
        <BuildTimeline
          id="real-history"
          open={false}
          cwd="/playback"
          environmentId={"test" as EnvironmentId}
          steps={[...steps, next]}
          screen={screen}
        />
      </div>,
    );
    expect(visible()?.dataset.buildId).toBe("playback:24");
    const latest = { ...next, id: "playback:25", at: 25000, text: circuit(31) };
    await rendered.rerender(
      <div className="relative h-[600px] w-[900px]">
        <BuildTimeline
          id="real-history"
          open={false}
          cwd="/playback"
          environmentId={"test" as EnvironmentId}
          steps={[...steps, next, latest]}
          screen={screen}
        />
      </div>,
    );
    expect(visible()?.dataset.buildId).toBe("playback:24");
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:25"));
    expect(rendered.container.querySelectorAll('iframe[title="Saved build preview"]')).toHaveLength(
      2,
    );
  },
);
