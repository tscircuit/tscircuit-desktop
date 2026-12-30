import "~/index.css";
import { useLayoutEffect } from "react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";

const fixture = vi.hoisted(() => ({
  circuit: "[]",
  storedBuild: true,
  source: "export default () => null",
  openCircuithub: vi.fn(),
}));
vi.mock(import("../../src/tscircuit/CircuitPanel"), async (original) => ({
  ...(await original()),
  useBuiltCircuit: () =>
    fixture.storedBuild
      ? {
          status: "current" as const,
          files: {
            fsMap: { "board.circuit.json": fixture.circuit },
            mainComponentPath: "board.circuit.json",
          },
        }
      : { status: "none" as const },
}));
vi.mock(import("../../src/tscircuit/projectFsMap"), async (original) => ({
  ...(await original()),
  loadProjectFsMap: async () => ({
    fsMap: { "index.tsx": fixture.source },
    hashedFiles: null,
    truncated: false,
  }),
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({
    src: "about:blank#viewer",
    sandbox: "allow-scripts allow-same-origin",
    targetOrigin: "*",
  }),
}));
vi.mock(import("../../src/tscircuit/orderActions"), async (original) => ({
  ...(await original()),
  openCircuithubPane: fixture.openCircuithub,
}));

import { useRightPanelStore } from "~/rightPanelStore";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import OrderPanel from "../../src/tscircuit/OrderPanel";
import { readCircuithubEstimate } from "../../src/tscircuit/circuithubEstimate";
import { requestFromViewer } from "../../src/tscircuit/orderRequest";
import { useRunFrameController } from "../../src/tscircuit/useRunFrameController";

it.each(["layout", "ref"] as const)(
  "accepts an early viewer-ready message during %s",
  async (timing) => {
    const dispatch = vi.fn();
    function EarlyReadyViewer() {
      const { frameRef, frame, status } = useRunFrameController({
        fsMap: null,
        mainComponentPath: null,
        screen: "bom",
        dispatch,
      });
      const announceReady = (element: HTMLIFrameElement | null) => {
        if (element === null || element.getAttribute("src") === "about:blank") return;
        window.dispatchEvent(
          new MessageEvent("message", {
            source: element.contentWindow,
            data: {
              runframe_type: "runframe_ready_to_receive",
              runframe_capabilities: ["show_header", "active_tab", "render_events"],
            },
          }),
        );
      };
      useLayoutEffect(() => {
        if (timing === "layout") announceReady(frameRef.current);
      }, [frame.src, frameRef]);
      const attach = (element: HTMLIFrameElement | null) => {
        frameRef.current = element;
        if (timing !== "ref" || element === null) return;
        const observer = new MutationObserver(() => announceReady(element));
        observer.observe(element, { attributes: true, attributeFilter: ["src"] });
        announceReady(element);
        return () => {
          observer.disconnect();
          frameRef.current = null;
        };
      };
      return (
        <>
          <iframe ref={attach} src={frame.src} sandbox={frame.sandbox} title="Early viewer" />
          <output data-testid="viewer-status">{status}</output>
        </>
      );
    }
    // The iframe can announce readiness as soon as its cached script executes.
    await using screen = await render(<EarlyReadyViewer />, { router: false });
    await expect.element(screen.getByTestId("viewer-status")).toHaveTextContent("ready");
  },
);

const board = [
  { type: "pcb_board", width: 30, height: 20, num_layers: 2 },
  {
    type: "pcb_component",
    pcb_component_id: "pcb",
    source_component_id: "source",
    layer: "top",
    width: 1.6,
    height: 0.8,
  },
  {
    type: "source_component",
    source_component_id: "source",
    name: "R1",
    ftype: "simple_resistor",
    resistance: 1000,
  },
  ...[0, 1].map((x) => ({
    type: "pcb_smtpad",
    pcb_component_id: "pcb",
    shape: "rect",
    x,
    y: 0,
    width: 0.6,
    height: 0.5,
  })),
];
const estimate = (total: number) => ({
  calibrated_on: "2026-12-01",
  estimate: {
    quantity: 5,
    notes: [],
    gridProto: { eligible: false, reasons: ["through-hole parts: J1"] },
    offers: [
      {
        fab: "us",
        service: "standard",
        leadTimeDays: [5, 8],
        boards: 40,
        parts: 10,
        assembly: total - 50,
        total,
        perBoard: total / 5,
      },
    ],
  },
});

it("loads suppliers independently, shows five-board prices and rejects responses from an older design", async () => {
  fixture.circuit = JSON.stringify(board);
  fixture.storedBuild = true;
  fixture.source = "export default () => null";
  fixture.openCircuithub.mockReset();
  const props = {
    environmentId: "test" as EnvironmentId,
    cwd: "/estimate",
    visible: true,
    threadRef: { environmentId: "test", threadId: "estimate" } as ScopedThreadRef,
  };
  // Estimates depend on the circuit/viewer lifecycle, not navigation routes.
  await using screen = await render(<OrderPanel {...props} workspaceMutationId="first" />, {
    router: false,
  });
  await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
  const frame = document.querySelector("iframe")!;
  using posts = vi.spyOn(frame.contentWindow!, "postMessage");
  const send = (data: unknown) =>
    act(() =>
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data })),
    );
  await send({
    runframe_type: "runframe_ready_to_receive",
    runframe_capabilities: ["show_header", "active_tab", "render_events"],
  });
  const requests = (kind: string) =>
    posts.mock.calls.flatMap(([data]) =>
      data.tscircuit_desktop_type === "get_order_output" && data.kind === kind ? [data] : [],
    );
  await vi.waitFor(() => expect(requests("circuithub_estimate")).toHaveLength(1));
  await vi.waitFor(() => expect(requests("jlcpcb_quote")).toHaveLength(1));
  const oldJlcpcb = requests("jlcpcb_quote")[0]!;
  expect(requests("circuithub_estimate")[0].circuit_json_text).toBe(fixture.circuit);
  const pricing = estimate(150);
  pricing.estimate.offers.push(
    { ...pricing.estimate.offers[0]!, service: "priority_express", total: 200, perBoard: 40 },
    {
      ...pricing.estimate.offers[0]!,
      fab: "overseas",
      service: "flexible",
      total: 100,
      perBoard: 20,
    },
  );
  await send({
    tscircuit_desktop_type: "order_output",
    request_id: requests("circuithub_estimate")[0].request_id,
    ok: true,
    ...pricing,
    estimate: {
      ...pricing.estimate,
      gridProto: { eligible: true, boards: 5, parts: 10, assembly: 15, total: 30, perBoard: 6 },
    },
  });
  await expect
    .element(screen.getByRole("button", { name: /CircuitHub.*5 assembled.*\$100.00/ }))
    .toBeVisible();
  expect(screen.getByRole("button", { name: /^JLCPCB/ }).element().textContent).toContain(
    "Estimating",
  );
  await screen.getByRole("button", { name: /CircuitHub.*5 assembled/ }).click();
  await expect.element(screen.getByRole("table")).toBeVisible();
  expect(screen.getByRole("table").element().querySelectorAll("tbody tr")).toHaveLength(2);
  await expect.element(screen.getByText("United States", { exact: true })).toBeVisible();
  await screen
    .getByRole("button", { name: "View CircuitHub estimate details", exact: true })
    .click();
  expect(
    useRightPanelStore.getState().byThreadKey[scopedThreadKey(props.threadRef)]?.surfaces,
  ).toContainEqual({
    id: "circuithub-estimate",
    kind: "circuithub-estimate",
    relativePath: "index.tsx",
  });
  await expect.element(screen.getByText("Grid Proto · Eligible", { exact: true })).toBeVisible();
  const jlcpcbRequests = requests("jlcpcb_quote").length;
  await screen.rerender(
    <OrderPanel {...props} mode="circuithub-estimate" workspaceMutationId="first" />,
  );
  await expect
    .element(screen.getByRole("heading", { name: "CircuitHub estimate", exact: true }))
    .toBeVisible();
  expect(screen.getByRole("table").element().querySelectorAll("tbody tr")).toHaveLength(3);
  expect(requests("jlcpcb_quote")).toHaveLength(jlcpcbRequests);
  await screen.getByText("Estimate information", { exact: true }).click();
  await expect.element(screen.getByText(/All offers use US assembly/)).toBeVisible();
  await screen.rerender(<OrderPanel {...props} workspaceMutationId="first" />);
  await expect.element(screen.getByText("Grid Proto · Eligible", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("~$30.00 · 5–8 days", { exact: true })).toBeVisible();
  await screen
    .getByRole("button", { name: "Get CircuitHub manufacturing quotes", exact: true })
    .click();
  expect(fixture.openCircuithub).toHaveBeenCalledWith(props.threadRef, "index.tsx");
  const jlcpcbBeforeChange = requests("jlcpcb_quote").length;
  fixture.circuit = JSON.stringify([{ ...board[0], width: 40 }, ...board.slice(1)]);
  await screen.rerender(<OrderPanel {...props} workspaceMutationId="second" />);
  await vi.waitFor(() => expect(requests("jlcpcb_quote")).toHaveLength(jlcpcbBeforeChange + 1));
  await send({
    tscircuit_desktop_type: "order_output",
    request_id: oldJlcpcb.request_id,
    ok: true,
    quote: {
      order: { quantity: 5, assembledQuantity: 5 },
      summary: { rows: [{ label: "Old total", total: 1 }], grandTotal: { total: 1 } },
    },
  });
  expect(screen.getByRole("button", { name: /^JLCPCB/ }).element().textContent).toContain(
    "Estimating",
  );
  const current = requests("jlcpcb_quote").at(-1)!;
  await send({
    tscircuit_desktop_type: "order_output",
    request_id: current.request_id,
    ok: true,
    quote: {
      order: { quantity: 5, assembledQuantity: 5 },
      excluded_designators: ["U1"],
      summary: {
        rows: [{ label: "Assembly and parts", total: 57.41 }],
        grandTotal: { total: 57.41 },
      },
    },
  });
  await screen
    .getByRole("button", { name: /JLCPCB.*5 assembled boards.*Partial estimate.*\$57.41/ })
    .click();
  expect(screen.container.textContent).not.toContain("$57.41+");
  await expect.element(screen.getByText("Priced subtotal", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/no JLCPCB part was found.*U1/)).toBeVisible();
  await send({
    tscircuit_desktop_type: "order_output",
    request_id: requests("circuithub_estimate").at(-1)!.request_id,
    ok: false,
    error_message: "Invalid board dimensions",
  });
  await expect
    .element(
      screen.getByText(/CircuitHub's price could not be estimated: Invalid board dimensions/),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: /JLCPCB.*\$57.41/ })).toBeVisible();
  await screen.rerender(
    <OrderPanel {...props} mode="circuithub-estimate" workspaceMutationId="second" />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Get live quote", exact: true }))
    .toBeVisible();
});

it.each([
  { assumed: true, missingFee: false, total: 57.08, label: "Estimated total" },
  { assumed: false, missingFee: true, total: 81.58, label: "Priced subtotal" },
])(
  "keeps JLCPCB pricing qualifications without excluded parts ($label)",
  async ({ assumed, missingFee, total, label }) => {
    fixture.circuit = JSON.stringify(board.slice(0, 1));
    fixture.storedBuild = true;
    const props = {
      environmentId: "test" as EnvironmentId,
      cwd: "/panel",
      visible: true,
      threadRef: { environmentId: "test", threadId: "panel" } as ScopedThreadRef,
    };
    await using screen = await render(<OrderPanel {...props} workspaceMutationId="panel" />, {
      router: false,
    });
    await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    const frame = document.querySelector("iframe")!;
    using posts = vi.spyOn(frame.contentWindow!, "postMessage");
    const send = (data: unknown) =>
      act(() =>
        window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data })),
      );
    await send({
      runframe_type: "runframe_ready_to_receive",
      runframe_capabilities: ["show_header", "active_tab", "render_events"],
    });
    const request = () =>
      posts.mock.calls.find(
        ([data]) =>
          data.tscircuit_desktop_type === "get_order_output" && data.kind === "jlcpcb_quote",
      )?.[0];
    await vi.waitFor(() => expect(request()).toBeDefined());
    await send({
      tscircuit_desktop_type: "order_output",
      request_id: request()!.request_id,
      ok: true,
      quote: {
        order: { quantity: 5, panelDesignsAssumed: assumed },
        excluded_designators: [],
        summary: {
          partial: missingFee,
          missingPanelFee: missingFee,
          rows: [{ label: "PCB fabrication and shipping", total }],
          grandTotal: { total },
        },
      },
    });
    const row = screen.getByRole("button", { name: /^JLCPCB/ });
    await vi.waitFor(() => expect(row.element().textContent).toContain(`~$${total}`));
    expect(row.element().textContent?.includes("Partial estimate")).toBe(missingFee);
    await row.click();
    await expect.element(screen.getByText(label, { exact: true })).toBeVisible();
    const note = assumed ? "One design per panel is assumed." : "The PCB panel fee is excluded.";
    await expect.element(screen.getByText(note, { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("no JLCPCB part was found");
  },
);

it("refreshes estimates after every completed source build and waits while the next board is routing", async () => {
  fixture.storedBuild = false;
  fixture.source = "export default () => <board width={18} height={12} />";
  fixture.openCircuithub.mockReset();
  const props = {
    environmentId: "test" as EnvironmentId,
    cwd: "/completed-builds",
    visible: true,
    threadRef: { environmentId: "test", threadId: "completed-builds" } as ScopedThreadRef,
  };
  // The source-to-viewer lifecycle supplies the completed board independently of routes.
  await using screen = await render(<OrderPanel {...props} workspaceMutationId="first" />, {
    router: false,
  });
  await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
  const frame = document.querySelector("iframe")!;
  using posts = vi.spyOn(frame.contentWindow!, "postMessage");
  const send = (data: unknown) =>
    act(() =>
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data })),
    );
  const event = (detail: Record<string, unknown>) =>
    send({ runframe_type: "runframe_event", runframe_event: detail });
  const requests = (kind: string) =>
    posts.mock.calls.flatMap(([data]) =>
      data.tscircuit_desktop_type === "get_order_output" && data.kind === kind ? [data] : [],
    );
  await send({
    runframe_type: "runframe_ready_to_receive",
    runframe_capabilities: ["show_header", "active_tab", "render_events"],
  });
  await vi.waitFor(() =>
    expect(
      posts.mock.calls.some(([m]) => m.runframe_props?.fsMap?.["index.tsx"] === fixture.source),
    ).toBe(true),
  );
  for (const [revision, price] of [
    ["first", 150],
    ["second", 175],
  ] as const) {
    const count = revision === "first" ? 1 : 2;
    if (revision === "second") {
      fixture.source = "export default () => <board width={24} height={12} />";
      await screen.rerender(<OrderPanel {...props} workspaceMutationId={revision} />);
      await vi.waitFor(() =>
        expect(
          posts.mock.calls.some(([m]) => m.runframe_props?.fsMap?.["index.tsx"] === fixture.source),
        ).toBe(true),
      );
    }
    await event({ type: "render_started" });
    await event({
      type: "render_finished",
      circuit_json_element_counts: { pcb_board: 1, pcb_component: 2 },
    });
    expect(requests("circuithub_estimate")).toHaveLength(count - 1);
    expect(requests("jlcpcb_quote")).toHaveLength(count - 1);
    await event({ type: "run_completed", has_execution_error: false });
    await vi.waitFor(() => expect(requests("circuithub_estimate")).toHaveLength(count));
    await vi.waitFor(() => expect(requests("jlcpcb_quote")).toHaveLength(count));
    const current = requests("circuithub_estimate").at(-1)!;
    expect(current.circuit_json_text).toBeUndefined();
    await send({
      tscircuit_desktop_type: "order_output",
      request_id: current.request_id,
      ok: true,
      ...estimate(price),
    });
    await expect
      .element(screen.getByRole("button", { name: new RegExp(`CircuitHub.*\\$${price}.00`) }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Grid Proto · Not eligible", { exact: true }))
      .toBeVisible();
    await send({
      tscircuit_desktop_type: "order_output",
      request_id: requests("jlcpcb_quote").at(-1)!.request_id,
      ok: false,
      error_message: "No catalog price in this fixture",
    });
  }
});

it("calculates CircuitHub estimates inside the real sandboxed viewer without sign-in or a CircuitHub API", async () => {
  const loaded = vi.fn();
  // This exercises the bundled viewer asset and its opaque browser origin directly.
  await using screen = await render(
    <iframe
      title="Offline estimate viewer"
      src="/tscircuit-viewer/frame.html"
      sandbox="allow-scripts"
      onLoad={loaded}
    />,
    { router: false },
  );
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled(), { timeout: 30_000 });
  const frame = screen.getByTitle("Offline estimate viewer").element() as HTMLIFrameElement;
  const payload = await requestFromViewer({
    viewer: frame.contentWindow!,
    targetOrigin: "*",
    timeoutMs: 30_000,
    request: {
      kind: "circuithub_estimate",
      projectName: "resistor",
      circuitJsonText: JSON.stringify(board),
    },
  });
  const result = readCircuithubEstimate(payload)!;
  expect(result.quantity).toBe(5);
  expect(result.offers).toHaveLength(8);
  expect(result.offers.every((offer) => Number.isFinite(offer.total) && offer.total > 0)).toBe(
    true,
  );
});
