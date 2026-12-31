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
    const timeline = (items: typeof steps, open = true) => (
      <div className="relative h-[600px] w-[900px]">
        <BuildTimeline
          id="real-history"
          open={open}
          cwd="/playback"
          environmentId={"test" as EnvironmentId}
          steps={items}
          screen={screen}
        />
      </div>
    );
    await using rendered = await render(timeline(steps), { router: false });
    const slider = rendered
      .getByRole("slider", { name: "Scrub builds" })
      .element() as HTMLInputElement;
    expect(rendered.container.querySelector('[data-build-id="playback:23"]')).not.toBeNull();
    const seenFrames = new Set<HTMLIFrameElement>();
    const visible = () =>
      rendered.container.querySelector<HTMLElement>("[data-build-id]:not([inert])");
    const scrub = async (value: number) => {
      await act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          slider,
          String(value),
        );
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    for (const index of [22, 21, 12, 0, 18, 3, 23, 5, 22, 0]) {
      await scrub(index);
      await vi.waitFor(
        () => {
          expect(visible()?.dataset.buildId).toBe("playback:" + index);
          expect(visible()?.dataset.previewStatus).toBe("ready");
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

    // A delayed archive listing inserts an older build while the user is paused.
    await scrub(1.6);
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:2"), {
      timeout: 30_000,
    });
    const older = {
      id: "older",
      at: -1000,
      fingerprints: { pcb: "older", schematic: "older" },
      text: circuit(25),
    };
    await rendered.rerender(timeline([older, ...steps]));
    expect(slider.valueAsNumber).toBeCloseTo(2.6);
    expect(slider.getAttribute("aria-valuetext")).toBe("00:00:03");
    expect(visible()?.dataset.buildId).toBe("playback:2");
    await rendered.rerender(timeline(steps));
    expect(slider.valueAsNumber).toBeCloseTo(1.6);

    // A session entry can be evicted while the same snapshot is available on disk.
    const saved = { ...steps[2]!, id: "saved:2" };
    await rendered.rerender(timeline([steps[0]!, saved, ...steps.slice(3)]));
    expect(slider.valueAsNumber).toBeCloseTo(0.6);
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe(saved.id), {
      timeout: 30_000,
    });
    await rendered.rerender(timeline(steps));

    await scrub(22.6);
    await act(() => slider.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:23"));
    const next = { ...steps[23]!, id: "playback:24", at: 24000, text: circuit(30) };
    await rendered.rerender(timeline([...steps, next]));
    expect(visible()?.dataset.buildId).toBe("playback:23");
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:24"));
    await expect.element(rendered.getByRole("slider")).toHaveAttribute("aria-valuetext", "Live");
    await rendered.rerender(timeline([...steps, next], false));
    expect(visible()?.dataset.buildId).toBe("playback:24");
    const latest = { ...next, id: "playback:25", at: 25000, text: circuit(31) };
    await rendered.rerender(timeline([...steps, next, latest], false));
    expect(visible()?.dataset.buildId).toBe("playback:24");
    await vi.waitFor(() => expect(visible()?.dataset.buildId).toBe("playback:25"));
    expect(rendered.container.querySelectorAll('iframe[title="Saved build preview"]')).toHaveLength(
      2,
    );
  },
);
