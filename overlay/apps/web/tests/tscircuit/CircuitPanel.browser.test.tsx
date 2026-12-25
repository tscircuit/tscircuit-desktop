import "~/index.css";
import { page } from "vite-plus/test/browser";
import type { ComponentProps } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "~/rightPanelStore";
import { CircuitSplitControl } from "../../src/tscircuit/CircuitSplitControl";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import type { ComposerThreadTarget } from "~/composerDraftStore";

const fixture = vi.hoisted(() => ({ source: "export default () => null" }));

vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({
  loadProjectFsMap: async () => ({
    fsMap: {
      "index.tsx": "export default () => null",
      "power/regulator.circuit.tsx": fixture.source,
    },
    hashedFiles: null,
    truncated: false,
  }),
  pickEntryFile: () => "index.tsx",
  readBuiltCircuitJson: async () => null,
  readWorkspacePreviewFile: async () => null,
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({
    src: "about:blank",
    sandbox: "allow-scripts allow-same-origin",
    targetOrigin: "*",
  }),
}));

// Keep the dialog boundary observable without opening external report destinations.
vi.mock(import("../../src/tscircuit/AutorouterReportDialog"), () => ({
  AutorouterReportDialog: (props) => (
    <output data-testid="routing-report">{props.phases.map((phase) => phase.id).join(",")}</output>
  ),
}));

const { openOrderPane } = vi.hoisted(() => ({ openOrderPane: vi.fn() }));
vi.mock(import("../../src/tscircuit/orderActions"), async (importOriginal) => ({
  ...(await importOriginal()),
  openOrderPane,
}));

const { loadPlacementCircuit } = vi.hoisted(() => ({ loadPlacementCircuit: vi.fn() }));
vi.mock(import("../../src/tscircuit/placementSurface"), async (importOriginal) => ({
  ...(await importOriginal()),
  loadPlacementCircuit,
}));

import { PersistentQuoteSurface } from "../../src/tscircuit/PersistentQuoteSurface";
import { useTimelineStore } from "../../src/tscircuit/timelineBuilds";
import type { RightPanelSurface } from "~/rightPanelStore";
import CircuitPanel from "../../src/tscircuit/CircuitPanel";
import { BuildTimeline } from "../../src/tscircuit/BuildTimeline";

function Harness(props: ComponentProps<typeof CircuitPanel>) {
  const split = useRightPanelStore(
    (state) =>
      state.byThreadKey[scopedThreadKey(props.threadRef)]?.surfaces.some(
        (surface) => surface.kind === "circuit" && surface.split === true,
      ) ?? false,
  );
  return (
    <>
      <CircuitSplitControl threadRef={props.threadRef} split={split} />
      <CircuitPanel {...props} split={split} />
    </>
  );
}

function send(frame: HTMLIFrameElement, data: unknown) {
  window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
}
function ready(frame: HTMLIFrameElement) {
  send(frame, {
    runframe_type: "runframe_ready_to_receive",
    runframe_capabilities: ["show_header", "active_tab", "render_events"],
  });
}
function rendered(frame: HTMLIFrameElement) {
  send(frame, {
    runframe_type: "runframe_event",
    runframe_event: {
      type: "render_finished",
      circuit_json_element_counts: { pcb_board: 1, schematic_component: 1 },
    },
  });
}

it("keeps the viewer in place and opens the same Placement tab from 3D and PCB", async () => {
  const threadRef = { environmentId: "test", threadId: "placement" } as ScopedThreadRef;
  const panels = useRightPanelStore.getState();
  panels.openFile(threadRef, "index.tsx");
  const board = [{ type: "pcb_board", pcb_board_id: "board", width: 10, height: 10 }];
  loadPlacementCircuit.mockReset();
  loadPlacementCircuit.mockResolvedValueOnce(board);
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "680px", height: "800px" });

  // This panel harness drives the viewer and tab store without a route.
  await using screen = await render(
    <CircuitPanel
      environmentId={threadRef.environmentId}
      cwd="/test"
      relativePath="index.tsx"
      visible
      workspaceMutationId={null}
      composerDraftTarget={threadRef}
      threadRef={threadRef}
    />,
    { container, router: false },
  );
  await vi.waitFor(() => expect(document.querySelectorAll("iframe")).toHaveLength(1));
  const frame = document.querySelector("iframe")!;
  using stackupPosts = vi.spyOn(frame.contentWindow!, "postMessage");
  await act(() => ready(frame));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  const placementButton = page.getByRole("button", { name: "Edit Placement", exact: true });
  await expect.element(placementButton).toBeDisabled();
  await page.getByTestId("placement-tooltip-trigger").hover();
  await expect.element(page.getByText("Needs 1 PCB board", { exact: true })).toBeVisible();
  await act(() => rendered(frame));
  await act(() =>
    send(frame, {
      runframe_type: "runframe_event",
      runframe_event: { type: "run_completed", has_execution_error: false },
    }),
  );

  await expect.element(placementButton).toBeEnabled();
  await vi.waitFor(() => expect(document.querySelector('[data-slot="tooltip-popup"]')).toBeNull());

  const tools = screen.getByRole("group", { name: "Circuit tools" });
  const editPlacement = tools.getByRole("button", { name: "Edit Placement", exact: true });
  const timeline = tools.getByRole("button", { name: "Timeline", exact: true });
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  const pcbBounds = frame.getBoundingClientRect().toJSON();
  await expect.element(timeline).toHaveAttribute("aria-expanded", "false");
  await expect.element(timeline).toBeDisabled();
  await expect.element(timeline).not.toHaveAttribute("title");
  await page.getByTestId("timeline-tooltip-trigger").hover();
  await expect.element(page.getByText("Needs 2 different builds", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "PCB", exact: true }).hover();
  await expect
    .element(screen.getByRole("button", { name: "Build timeline" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Placement", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  await expect.element(timeline).toBeDisabled();
  expect(tools.element().textContent).toBe("Timeline");
  expect(frame.getBoundingClientRect().toJSON()).toEqual(pcbBounds);
  await screen.getByRole("button", { name: "3D", exact: true }).click();
  await expect.element(timeline).not.toBeInTheDocument();
  expect(frame.getBoundingClientRect().toJSON()).toEqual(pcbBounds);
  await editPlacement.click();

  await vi.waitFor(() => {
    const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    expect(panel?.surfaces).toHaveLength(2);
    expect(panel?.surfaces.find((surface) => surface.id === panel.activeSurfaceId)).toMatchObject({
      kind: "placement",
      relativePath: "index.tsx",
      circuitJson: board,
    });
  });
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await expect.element(timeline).toBeDisabled();
  expect(frame.getBoundingClientRect().toJSON()).toEqual(pcbBounds);
  await editPlacement.click();
  expect(loadPlacementCircuit).toHaveBeenCalledTimes(1);
  expect(
    useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.surfaces,
  ).toHaveLength(2);
  await act(() =>
    send(frame, {
      runframe_type: "runframe_event",
      runframe_event: {
        type: "circuit_json_changed",
        circuit_json_element_counts: {
          pcb_board: 1,
          schematic_component: 1,
          simulation_experiment: 1,
        },
      },
    }),
  );
  await screen.getByRole("button", { name: "Simulation", exact: true }).click();
  expect(frame.getBoundingClientRect().height).toBeLessThanOrEqual(420);
  expect(frame.getBoundingClientRect().height).toBeLessThan(pcbBounds.height);
  container.style.width = "360px";
  await vi.waitFor(() => expect(frame.getBoundingClientRect().height).toBe(270));
  container.style.height = "250px";
  await vi.waitFor(() => expect(frame.getBoundingClientRect().height).toBeLessThan(250));
  Object.assign(container.style, { width: "680px", height: "800px" });
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  expect(frame.getBoundingClientRect().height).toBe(pcbBounds.height);
  await act(() =>
    send(frame, {
      runframe_type: "runframe_event",
      runframe_event: {
        type: "circuit_json_changed",
        circuit_json_element_counts: { pcb_board: 1, pcb_stackup: 1 },
      },
    }),
  );
  await screen.getByRole("button", { name: "Stackup", exact: true }).click();
  await vi.waitFor(() =>
    expect(
      stackupPosts.mock.calls.some(([message]) => message.runframe_props?.activeTab === "stackup"),
    ).toBe(true),
  );
  expect(document.querySelector("iframe")).toBe(frame);
  expect(frame.getBoundingClientRect().height).toBe(pcbBounds.height);
});

it("stacks at most two panes, isolates navigation/errors, and closes with focus retained", async () => {
  const props = {
    environmentId: "test" as EnvironmentId,
    cwd: "/test",
    relativePath: "index.tsx",
    visible: true,
    workspaceMutationId: null,
    composerDraftTarget: {} as ComposerThreadTarget,
    threadRef: { environmentId: "test", threadId: "thread" } as ScopedThreadRef,
  };
  useRightPanelStore.getState().open(props.threadRef, "circuit");
  // This isolated circuit panel has no route-dependent behavior.
  await using screen = await render(<Harness {...props} />, { router: false });
  await expect
    .element(screen.getByRole("button", { name: "Split circuit view", exact: true }))
    .toBeVisible();
  await vi.waitFor(() => expect(document.querySelectorAll("iframe")).toHaveLength(1));
  const topFrame = document.querySelector("iframe")!;
  await act(() => ready(topFrame));
  await act(() => rendered(topFrame));
  await screen.getByRole("button", { name: "Split circuit view", exact: true }).click();
  await vi.waitFor(() => expect(document.querySelectorAll("iframe")).toHaveLength(2));
  await expect
    .element(screen.getByRole("button", { name: "Close split circuit view", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  const panel = document.querySelector("[data-circuit-panel]")!;
  expect(panel.classList.contains("flex-col")).toBe(true);
  expect(panel.classList.contains("divide-y")).toBe(true);
  expect(panel.children[0]?.getAttribute("aria-label")).toBe("Primary circuit view");
  expect(panel.children[1]?.getAttribute("aria-label")).toBe("Secondary circuit view");
  expect(document.querySelectorAll('button[aria-label="Order"]')).toHaveLength(1);
  await screen.getByRole("button", { name: "Order", exact: true }).click();
  expect(openOrderPane).toHaveBeenCalledWith(props.threadRef);
  const bottomFrame = document.querySelectorAll("iframe")[1]!;
  await act(() => ready(bottomFrame));
  await act(() => rendered(bottomFrame));
  await act(() => {
    send(topFrame, {
      tscircuit_desktop_type: "autorouter_phases",
      phases: [{ id: "primary-route", status: "complete" }],
    });
    send(bottomFrame, {
      tscircuit_desktop_type: "autorouter_phases",
      phases: [{ id: "comparison-route", status: "complete" }],
    });
  });
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-testid="routing-report"]')).toHaveLength(1);
    expect(document.querySelector('[data-testid="routing-report"]')?.textContent).toBe(
      "primary-route",
    );
  });
  await act(() =>
    send(bottomFrame, {
      runframe_type: "runframe_event",
      runframe_event: { type: "active_tab_changed", tab: "cad" },
    }),
  );
  const top = document.querySelector('[aria-label="Primary circuit view"]')!;
  const bottom = document.querySelector('[aria-label="Secondary circuit view"]')!;
  await vi.waitFor(() => {
    expect(top.textContent).not.toContain("1 error");
    expect(bottom.querySelector('[data-state="on"], [aria-pressed="true"]')?.textContent).toContain(
      "3D",
    );
  });
  await act(() =>
    send(bottomFrame, {
      runframe_type: "runframe_event",
      runframe_event: { type: "error", error_message: "Bottom failed" },
    }),
  );
  await vi.waitFor(() => {
    expect(bottom.textContent).toContain("1 error");
    expect(top.textContent).not.toContain("1 error");
  });
  await screen.rerender(<Harness {...props} cwd={undefined} />);
  await screen.getByRole("button", { name: "Close split circuit view", exact: true }).click();
  expect(document.querySelectorAll("iframe")).toHaveLength(1);
  expect(document.querySelector("iframe")).toBe(topFrame);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Split circuit view");
});

it("records completed preview builds under the opened circuit path and scrubs between markers", async () => {
  const props = {
    environmentId: "test" as EnvironmentId,
    cwd: "/test",
    relativePath: "index.tsx",
    visible: true,
    workspaceMutationId: null,
    composerDraftTarget: {} as ComposerThreadTarget,
    threadRef: { environmentId: "test", threadId: "thread" } as ScopedThreadRef,
  };
  const file = "power/regulator.circuit.tsx";
  const panel = (relativePath: string, revision: string) => (
    <CircuitPanel {...props} relativePath={relativePath} workspaceMutationId={revision} />
  );
  await using screen = await render(panel(file, "initial"), { router: false });
  const frame = document.querySelector("iframe")!;
  using posted = vi.spyOn(frame.contentWindow!, "postMessage");
  await act(() => ready(frame));
  async function finishBuild(width: number, schematicX = 0) {
    await act(() => {
      rendered(frame);
      send(frame, { runframe_type: "runframe_event", runframe_event: { type: "run_completed" } });
    });
    await vi.waitFor(() =>
      expect(posted.mock.calls.some(([m]) => m.tscircuit_desktop_type === "get_circuit_json")).toBe(
        true,
      ),
    );
    const request = posted.mock.calls.findLast(
      ([m]) => m.tscircuit_desktop_type === "get_circuit_json",
    )![0];
    await act(() =>
      send(frame, {
        tscircuit_desktop_type: "circuit_json",
        request_id: request.request_id,
        ok: true,
        circuit_json: [
          { type: "pcb_board", pcb_board_id: "board", center: { x: 0, y: 0 }, width, height: 4 },
          {
            type: "schematic_component",
            schematic_component_id: "resistor",
            center: { x: schematicX, y: 0 },
          },
          {
            type: "schematic_group",
            schematic_group_id: "group",
            name: "group-" + width,
            center: { x: 0, y: 0 },
            width,
            height: 4,
            show_boundary: false,
          },
          {
            type: "schematic_trace",
            schematic_trace_id: "trace",
            subcircuit_connectivity_map_key: "net-" + width,
            edges: [{ from: { x: 0, y: 0 }, to: { x: 2, y: 0 } }],
            junctions: [],
          },
        ],
      }),
    );
    posted.mockClear();
  }
  await vi.waitFor(() =>
    expect(posted.mock.calls.some(([m]) => m.runframe_props?.mainComponentPath === file)).toBe(
      true,
    ),
  );
  await act(() => rendered(frame));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  const liveHeight = frame.getBoundingClientRect().height;
  const toolbarButton = screen.getByRole("button", { name: "Timeline", exact: true });
  await expect.element(toolbarButton).toBeDisabled();
  await finishBuild(5);
  await expect.element(toolbarButton).toBeDisabled();
  await expect.element(toolbarButton).toHaveAttribute("aria-expanded", "false");
  fixture.source += " // revised";
  await screen.rerender(panel(file, "edit"));
  await vi.waitFor(() =>
    expect(
      posted.mock.calls.some(([m]) => m.runframe_props?.fsMap?.[file] === fixture.source),
    ).toBe(true),
  );
  await finishBuild(7);
  fixture.source += " // revised again";
  await screen.rerender(panel(file, "second-edit"));
  await vi.waitFor(() =>
    expect(
      posted.mock.calls.some(([m]) => m.runframe_props?.fsMap?.[file] === fixture.source),
    ).toBe(true),
  );
  await finishBuild(9);
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  await expect.element(toolbarButton).toBeDisabled();
  expect(screen.getByRole("group", { name: "Circuit tools" }).element().textContent).toBe(
    "Timeline",
  );
  fixture.source += " // schematic only";
  await screen.rerender(panel(file, "schematic-edit"));
  await vi.waitFor(() =>
    expect(
      posted.mock.calls.some(([m]) => m.runframe_props?.fsMap?.[file] === fixture.source),
    ).toBe(true),
  );
  await finishBuild(9, 2);
  const scope = JSON.stringify([props.environmentId, props.cwd, file]);
  const timestamps = [1_000, 35_000, 130_000, 201_000];
  await act(() =>
    useTimelineStore.setState(({ builds }) => ({
      builds: builds.map((build) =>
        build.scope === scope ? { ...build, at: timestamps.shift()! } : build,
      ),
    })),
  );
  await expect.element(toolbarButton).toBeEnabled();
  await toolbarButton.click();
  await expect.element(toolbarButton).toHaveAttribute("aria-expanded", "true");
  const schematicSlider = screen.getByRole("slider", { name: "Scrub builds" });
  await expect.element(schematicSlider).toHaveAttribute("max", "1");
  const schematicRuler = schematicSlider.element().parentElement!.querySelector("svg")!;
  expect(Array.from(schematicRuler.querySelectorAll("text"), (label) => label.textContent)).toEqual(
    ["00:00:00", "00:03:20"],
  );
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await expect.element(toolbarButton).toHaveAttribute("aria-expanded", "true");
  expect(frame.getBoundingClientRect().height).toBe(liveHeight);
  const slider = screen.getByRole("slider", { name: "Scrub builds" });
  await expect.element(slider).toHaveAttribute("max", "2");
  const input = slider.element() as HTMLInputElement;
  expect(getComputedStyle(input).cursor).toBe("default");
  const ruler = input.parentElement!.querySelector("svg")!;
  const labels = Array.from(ruler.querySelectorAll("text"), (label) => label.textContent);
  expect(labels).toEqual(["00:00:00", "00:00:34", "00:02:09"]);
  const markers = Array.from(ruler.querySelectorAll<SVGPathElement>('path[d$="l5 5-5 5-5-5z"]'));
  expect(markers).toHaveLength(3);
  expect(markers.at(-1)?.getAttribute("fill")).toBe("var(--color-white)");
  const [first, middle, last] = markers.map((marker) => marker.getBBox().x);
  expect(middle).toBeCloseTo((first! + last!) / 2);
  expect(input.valueAsNumber).toBe(Number(input.max));
  const scrub = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await scrub("0.49");
  await expect.element(slider).toHaveValue("0.49");
  await expect.element(slider).toHaveAttribute("aria-valuetext", "00:00:00");
  await scrub("1.51");
  await expect.element(slider).toHaveValue("1.51");
  await expect.element(slider).toHaveAttribute("aria-valuetext", "Live");
  expect(markers.at(-1)?.getAttribute("fill")).toBe("var(--color-white)");
  await scrub("1.49");
  await expect.element(slider).toHaveValue("1.49");
  await expect.element(slider).toHaveAttribute("aria-valuetext", "00:00:34");
  expect(markers[1]?.getAttribute("fill")).toBe("var(--color-white)");
  await scrub("0.49");
  await expect.element(slider).toHaveValue("0.49");
  const selectedTime = input.getAttribute("aria-valuetext");
  expect(selectedTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  expect(selectedTime).toBe(labels[0]);
  await screen.rerender(panel("index.tsx", "other"));
  await expect
    .element(screen.getByRole("button", { name: "PCB", exact: true }))
    .toBeInTheDocument();
  await act(() => ready(document.querySelector("iframe")!));
  await act(() => rendered(document.querySelector("iframe")!));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await expect.element(toolbarButton).toBeDisabled();
  await screen.rerender(panel(file, "return"));
  await expect
    .element(screen.getByRole("button", { name: "PCB", exact: true }))
    .toBeInTheDocument();
  await act(() => ready(document.querySelector("iframe")!));
  await act(() => rendered(document.querySelector("iframe")!));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await screen.getByRole("button", { name: "Timeline", exact: true }).click();
  await expect
    .element(screen.getByRole("slider", { name: "Scrub builds" }))
    .toHaveAttribute("max", "2");
});

it("returns from Placement and Order without rebuilding until file contents change", async () => {
  const environmentId = "nav" as EnvironmentId;
  const threadRef = { environmentId, threadId: "round-trip" } as ScopedThreadRef;
  const file = "power/regulator.circuit.tsx";
  const scope = JSON.stringify([environmentId, "/round-trip", file]);
  const circuit = { id: "circuit", kind: "circuit", relativePath: file } as const;
  const order = { id: "order", kind: "order" } as const;
  const placement: RightPanelSurface = {
    id: "placement:round-trip",
    kind: "placement",
    workspaceRoot: "/round-trip",
    relativePath: file,
    circuitJson: [],
    canUsePrompt: false,
  };
  const panel = (active: RightPanelSurface, revision: string) => (
    <PersistentQuoteSurface
      surface={active}
      surfaces={[circuit, placement, order]}
      scopeKey={scope}
      visible
    >
      {(surface, visible) =>
        surface.kind === "circuit" ? (
          <CircuitPanel
            environmentId={environmentId}
            threadRef={threadRef}
            cwd="/round-trip"
            relativePath={file}
            visible={visible}
            workspaceMutationId={revision}
            composerDraftTarget={threadRef}
          />
        ) : (
          <div>{surface.kind}</div>
        )
      }
    </PersistentQuoteSurface>
  );
  await using screen = await render(panel(circuit, "initial"), { router: false });
  const frame = document.querySelector("iframe")!;
  using posts = vi.spyOn(frame.contentWindow!, "postMessage");
  const runs = () => posts.mock.calls.filter(([m]) => m.runframe_props?.fsMap);
  const builds = () => useTimelineStore.getState().builds.filter((build) => build.scope === scope);
  async function complete(width: number) {
    const start = posts.mock.calls.length;
    await act(() => {
      rendered(frame);
      send(frame, { runframe_type: "runframe_event", runframe_event: { type: "run_completed" } });
    });
    const request = () =>
      posts.mock.calls
        .slice(start)
        .find(([m]) => m.tscircuit_desktop_type === "get_circuit_json")?.[0];
    await vi.waitFor(() => expect(request()).toBeDefined());
    await act(() =>
      send(frame, {
        tscircuit_desktop_type: "circuit_json",
        request_id: request().request_id,
        ok: true,
        circuit_json: [{ type: "pcb_board", width, height: 10 }],
      }),
    );
  }
  await act(() => ready(frame));
  await vi.waitFor(() => expect(runs()).toHaveLength(1));
  await complete(5);
  await vi.waitFor(() => expect(builds()).toHaveLength(1));
  for (const tab of [placement, order]) {
    await screen.rerender(panel(tab, tab.id));
    expect(frame.closest("[hidden]")).not.toBeNull();
    await screen.rerender(panel(circuit, tab.id));
    expect(document.querySelector("iframe")).toBe(frame);
    expect(runs()).toHaveLength(1);
    expect(builds()).toHaveLength(1);
  }
  await screen.rerender(panel(order, "before-edit"));
  fixture.source += " // changed while ordering";
  await screen.rerender(panel(circuit, "after-edit"));
  await vi.waitFor(() => expect(runs()).toHaveLength(2));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Edit Placement", exact: true }))
    .toBeEnabled();
  const buildCount = builds().length;
  await screen.getByRole("button", { name: "Edit Placement", exact: true }).click();
  expect(loadPlacementCircuit.mock.calls.at(-1)?.[0]).toBe(builds().at(-1)?.text);
  expect(builds()).toHaveLength(buildCount);
  await complete(8);
  await vi.waitFor(() => expect(builds()).toHaveLength(2));
});

it("reuses two viewer frames for a long history and keeps the visible build during loading", async () => {
  const steps = Array.from({ length: 24 }, (_, i) => ({
    id: "cached:" + i,
    at: i * 1000,
    text: JSON.stringify([{ type: "pcb_board", width: i + 1 }]),
    fingerprints: { pcb: String(i), schematic: null },
  }));
  await using screen = await render(
    <BuildTimeline
      id="history"
      open
      cwd="/test"
      environmentId={"test" as EnvironmentId}
      steps={steps}
      screen="pcb"
    />,
    { router: false },
  );
  const input = screen.getByRole("slider", { name: "Scrub builds" }).element() as HTMLInputElement;
  const known = new Map<HTMLIFrameElement, { mock: { calls: unknown[][] } }>();
  const frames = () =>
    Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[title="Saved build preview"]'));
  const shown = () => document.querySelector<HTMLElement>("[data-build-id]:not([inert])");
  const scrub = (position: number) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        String(position),
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const finishPending = async () => {
    const pending = document.querySelector<HTMLElement>('[data-preview-status="loading"]');
    if (!pending) return;
    const id = pending.dataset.buildId!;
    const frame = pending.querySelector("iframe")!;
    let posted = known.get(frame);
    if (!posted) {
      posted = vi.spyOn(frame.contentWindow!, "postMessage");
      known.set(frame, posted);
      await act(() => ready(frame));
    }
    const path = `timeline-${encodeURIComponent(id)}.circuit.json`;
    await vi.waitFor(() =>
      expect(
        posted!.mock.calls.some(([value]) => {
          const message = value as {
            runframe_props?: { mainComponentPath?: string; fsMap?: Record<string, string> };
          };
          return (
            message.runframe_props?.mainComponentPath === path &&
            message.runframe_props.fsMap?.[path] === steps.find((build) => build.id === id)!.text
          );
        }),
      ).toBe(true),
    );
    await act(() => rendered(frame));
    await vi.waitFor(() =>
      expect(pending.dataset.buildId !== id || pending.dataset.previewStatus !== "loading").toBe(
        true,
      ),
    );
  };
  expect(document.querySelector('[data-build-id="cached:23"]')).not.toBeNull();
  for (const target of [22, 21, 8, 0, 18, 3, 23, 11, 20, 1, 22, 0]) {
    const previous = shown();
    await scrub(target);
    if (previous && shown()?.dataset.buildId !== "cached:" + target)
      expect(previous.inert).toBe(false);
    // Finish any in-flight preload, then the current scrub target.
    for (
      let attempt = 0;
      attempt < 3 && shown()?.dataset.buildId !== "cached:" + target;
      attempt++
    ) {
      await finishPending();
    }
    expect(shown()?.dataset.buildId).toBe("cached:" + target);
    expect(frames().length).toBeLessThanOrEqual(2);
  }
  expect(known.size).toBe(2);
  expect(frames()).toEqual([...known.keys()]);
});
