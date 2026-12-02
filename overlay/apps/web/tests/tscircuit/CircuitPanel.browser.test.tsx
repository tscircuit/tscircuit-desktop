import "~/index.css";
import type { ComponentProps } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "~/rightPanelStore";
import { RightPanelSurfaceContent } from "~/components/chat/RightPanelSurfaceContent";
import { CircuitSplitControl } from "../../src/tscircuit/CircuitSplitControl";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../test/render";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import type { SavedCircuitBuild } from "../../src/tscircuit/savedCircuitBuild";

const workspace = vi.hoisted(() => ({
  source: "",
  truncated: false,
  builds: [] as SavedCircuitBuild[],
  read: async (_path: string): Promise<string | null> => null,
}));
function setup() {
  useRightPanelStore.setState({ byThreadKey: {} });
  useRightPanelStore.getState().openFile(props.threadRef, "index.tsx");
  workspace.source = "export default () => null";
  workspace.truncated = false;
  workspace.builds = [];
  workspace.read = async () => null;
}

vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({
  loadProjectFsMap: async () => ({
    fsMap: { "index.tsx": workspace.source, "other.tsx": "export default () => null" },
    hashedFiles: null,
    truncated: workspace.truncated,
  }),
  pickEntryFile: () => "index.tsx",
  readBuiltCircuitJson: async (_env: unknown, _cwd: string, path: string) => workspace.read(path),
  readWorkspacePreviewFile: async () => null,
}));
vi.mock(import("../../src/tscircuit/circuitBuildHistory"), () => ({
  loadCircuitBuildHistory: async (_env: unknown, cwd: string) =>
    cwd === "/test" ? workspace.builds : [],
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({
    src: "about:blank",
    sandbox: "allow-scripts allow-same-origin",
    targetOrigin: "*",
  }),
}));

vi.mock(import("@tscircuit/3d-viewer-placement-editor"), () => ({
  CircuitJson3dPlacementViewer: ({ circuitJson }) => (
    <output data-testid="placement-input">{JSON.stringify(circuitJson)}</output>
  ),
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

vi.mock(import("~/components/files/FilePreviewPanel"), () => ({
  default: ({ onOpenFile }) => (
    <nav aria-label="Workspace files">
      <button onClick={() => onOpenFile("index.tsx")}>index.tsx</button>
      <button onClick={() => onOpenFile("other.tsx")}>other.tsx</button>
    </nav>
  ),
}));

import CircuitPanel from "../../src/tscircuit/CircuitPanel";

function Harness(props: ComponentProps<typeof CircuitPanel>) {
  const panel = useRightPanelStore((state) => state.byThreadKey[scopedThreadKey(props.threadRef)]);
  const surface = panel?.surfaces.find((tab) => tab.id === panel.activeSurfaceId) ?? null;
  const split = surface?.kind === "circuit" && surface.split === true;
  return (
    <>
      {surface?.kind === "circuit" && (
        <CircuitSplitControl threadRef={props.threadRef} split={split} />
      )}
      <RightPanelSurfaceContent
        surface={surface}
        surfaces={panel?.surfaces ?? []}
        activeSurfaceId={panel?.activeSurfaceId ?? null}
        threadRef={props.threadRef}
        environmentId={props.environmentId}
        visible={props.visible}
        composerDraftTarget={props.threadRef}
        keybindings={[]}
        configuredPreviewUrls={[]}
        workspaceMutationId={props.workspaceMutationId}
        getShortcutContext={() => ({
          terminalFocus: false,
          terminalOpen: false,
          previewFocus: false,
          previewOpen: false,
          isWeb: true,
          isDesktop: false,
        })}
        onSendAnnotation={() => {}}
        onCloseSurface={() => {}}
        terminal={{
          launchContext: null,
          keybindings: [],
          onAddTerminalContext: () => {},
          onSplitTerminal: () => {},
          onSplitTerminalVertical: () => {},
          onNewTerminal: () => {},
          onActiveTerminalChange: () => {},
          onCloseTerminal: () => {},
        }}
        pullRequest={{
          capabilityKnown: false,
          supported: false,
          projectId: null,
          pullRequests: [],
          linkedPullRequest: null,
          branchPullRequest: null,
          onBack: undefined,
        }}
        files={{
          workspaceRoot: props.cwd,
          projectName: "test",
          availableEditors: [],
          pendingSurfaceIds: new Set(),
          onOpenFile: (path) => useRightPanelStore.getState().openFile(props.threadRef, path),
          onPendingChange: () => {},
        }}
        sideChatParentPanel={{ openToolDiff: () => {}, runShellCommand: () => {} }}
      />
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

const props = {
  environmentId: "test" as EnvironmentId,
  cwd: "/test",
  relativePath: "index.tsx",
  visible: true,
  workspaceMutationId: null,
  composerDraftTarget: {} as ComposerThreadTarget,
  threadRef: { environmentId: "test", threadId: "thread" } as ScopedThreadRef,
};

it("stacks at most two panes, isolates navigation/errors, and closes with focus retained", async () => {
  setup();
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
  await screen.getByRole("button", { name: "Close split circuit view", exact: true }).click();
  expect(document.querySelectorAll("iframe")).toHaveLength(1);
  expect(document.querySelector("iframe")).toBe(topFrame);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Split circuit view");
});

it("reuses the split live previews across TSX files and repeated returns from history", async () => {
  setup();
  workspace.builds = [{ id: "archive:saved", at: 1, label: "Saved", path: "saved" }];
  workspace.read = async () => '[{"type":"pcb_board","pcb_board_id":"saved"}]';
  await using screen = await render(<Harness {...props} />, { router: false });
  await screen.getByRole("button", { name: "Split circuit view", exact: true }).click();
  const frames = () =>
    Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[title="Circuit preview"]'));
  await vi.waitFor(() => expect(frames()).toHaveLength(2));
  const [first, second] = frames();
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  using firstPosts = vi.spyOn(first!.contentWindow!, "postMessage");
  using secondPosts = vi.spyOn(second!.contentWindow!, "postMessage");
  await act(() => {
    ready(first!);
    ready(second!);
  });
  const selectedComponents = (calls: ReadonlyArray<ReadonlyArray<unknown>>) =>
    calls.flatMap(([message]) => {
      if (
        typeof message !== "object" ||
        message === null ||
        !("runframe_props" in message) ||
        typeof message.runframe_props !== "object" ||
        message.runframe_props === null ||
        !("mainComponentPath" in message.runframe_props)
      ) {
        return [];
      }
      return [message.runframe_props.mainComponentPath];
    });
  const finish = () =>
    act(() => {
      rendered(first!);
      rendered(second!);
    });
  await finish();
  await act(() => useRightPanelStore.getState().openFile(props.threadRef, "other.tsx"));
  expect(frames()[0]).toBe(first);
  expect(frames()[1]).toBe(second);
  await vi.waitFor(() => {
    expect(selectedComponents(firstPosts.mock.calls).at(-1)).toBe("other.tsx");
    expect(selectedComponents(secondPosts.mock.calls).at(-1)).toBe("other.tsx");
  });
  await finish();
  await act(() => useRightPanelStore.getState().open(props.threadRef, "files"));
  await expect.element(screen.getByRole("navigation", { name: "Workspace files" })).toBeVisible();
  expect(frames()[0]).toBe(first);
  expect(frames()[1]).toBe(second);
  await screen.getByRole("button", { name: "index.tsx", exact: true }).click();
  expect(frames()[0]).toBe(first);
  expect(frames()[1]).toBe(second);
  await vi.waitFor(() => {
    expect(selectedComponents(firstPosts.mock.calls).at(-1)).toBe("index.tsx");
    expect(selectedComponents(secondPosts.mock.calls).at(-1)).toBe("index.tsx");
  });
  await finish();
  for (let round = 0; round < 2; round++) {
    await screen.getByRole("combobox", { name: "Saved build" }).selectOptions("archive:saved");
    await vi.waitFor(() => expect(frames()).toHaveLength(4));
    await screen.getByRole("button", { name: "Back to live" }).click();
    expect(frames()).toHaveLength(4);
    expect(frames()[0]).toBe(first);
    expect(frames()[1]).toBe(second);
  }
  const switched = ["index.tsx", "other.tsx", "index.tsx"];
  expect(selectedComponents(firstPosts.mock.calls)).toEqual(switched);
  expect(selectedComponents(secondPosts.mock.calls)).toEqual(switched);
  const marker = (calls: typeof firstPosts.mock.calls) =>
    calls.flatMap(([posted]) => {
      const selection = posted?.runframe_props?.fsMap?.[".tscircuit-desktop/rebuild"];
      return typeof selection === "string" ? [selection] : [];
    });
  expect(marker(firstPosts.mock.calls)).toEqual(switched.map((path) => JSON.stringify([path, 0])));
  expect(marker(secondPosts.mock.calls)).toEqual(marker(firstPosts.mock.calls));
});

it("discards an unfinished preview's lifecycle events when switching files", async () => {
  setup();
  const files = (relativePath: string) => <CircuitPanel {...props} relativePath={relativePath} />;
  await using screen = await render(files("index.tsx"), { router: false });
  const previous = document.querySelector("iframe")!;
  const previousWindow = previous.contentWindow;
  using previousPosts = vi.spyOn(previous.contentWindow!, "postMessage");
  await act(() => ready(previous));
  await vi.waitFor(() => {
    expect(previousPosts.mock.lastCall?.[0]?.runframe_props.mainComponentPath).toBe("index.tsx");
  });
  await screen.rerender(files("other.tsx"));
  const active = document.querySelector("iframe")!;
  expect(active).not.toBe(previous);
  using activePosts = vi.spyOn(active.contentWindow!, "postMessage");
  await act(() => ready(active));
  await vi.waitFor(() => {
    expect(activePosts.mock.lastCall?.[0]?.runframe_props.mainComponentPath).toBe("other.tsx");
  });
  await act(() => {
    send(active, {
      tscircuit_desktop_type: "autorouter_phases",
      phases: [{ id: "current-route", status: "complete" }],
    });
    for (const message of [
      {
        runframe_type: "runframe_event",
        runframe_event: { type: "error", error_message: "Stale file error" },
      },
      {
        runframe_type: "runframe_event",
        runframe_event: { type: "run_completed", has_execution_error: true },
      },
      {
        tscircuit_desktop_type: "autorouter_phases",
        phases: [{ id: "stale-route", status: "complete" }],
      },
    ]) {
      window.dispatchEvent(new MessageEvent("message", { source: previousWindow, data: message }));
    }
    rendered(active);
  });
  expect(document.body.textContent).not.toContain("Stale file error");
  expect(document.querySelector('[data-testid="routing-report"]')?.textContent).toBe(
    "current-route",
  );
  expect(document.querySelector("iframe")).toBe(active);
});

it("opens saved builds in both panes without rerunning live source or accepting a late read", async () => {
  setup();
  workspace.truncated = true;
  const build = (id: string): SavedCircuitBuild => ({
    id: `archive:${id}`,
    at: 1,
    label: "Saved build",
    path: id,
  });
  workspace.builds = [build("older"), build("newer")];
  let finishOld!: (text: string) => void;
  const snapshot =
    '[{"type":"pcb_board","pcb_board_id":"saved"},{"type":"source_project_metadata","source_filesystem_md5_hash":"old-source"}]';
  workspace.read = (path) =>
    path === "older"
      ? new Promise((resolve) => {
          finishOld = resolve;
        })
      : Promise.resolve(snapshot);
  // The panel reads its workspace props without route state.
  await using screen = await render(<CircuitPanel {...props} split />, { router: false });
  const live = document.querySelector("iframe")!;
  using posted = vi.spyOn(live.contentWindow!, "postMessage");
  await act(() => ready(live));
  await vi.waitFor(() =>
    expect(document.querySelector('option[value="archive:older"]')).not.toBeNull(),
  );
  await screen.getByRole("combobox", { name: "Saved build" }).selectOptions("archive:older");
  await expect.element(screen.getByText("Loading saved build…", { exact: true })).toBeVisible();
  await screen.getByRole("combobox", { name: "Saved build" }).selectOptions("archive:newer");
  const historyFrames = () =>
    document.querySelectorAll<HTMLIFrameElement>(
      '[aria-label="Historical design"]:not([hidden]) iframe',
    );
  await vi.waitFor(() => expect(historyFrames()).toHaveLength(2));
  const first = historyFrames()[0]!;
  const second = historyFrames()[1]!;
  using firstPosts = vi.spyOn(first.contentWindow!, "postMessage");
  using secondPosts = vi.spyOn(second.contentWindow!, "postMessage");
  for (const [frame, sent] of [
    [first, firstPosts],
    [second, secondPosts],
  ] as const) {
    await act(() => ready(frame));
    await vi.waitFor(() =>
      expect(sent.mock.lastCall?.[0]?.runframe_props).toMatchObject({
        mainComponentPath: "playback/newer.circuit.json",
        fsMap: { "playback/newer.circuit.json": snapshot },
      }),
    );
  }
  await act(async () => {
    finishOld('[{"type":"pcb_board","pcb_board_id":"late"}]');
    await Promise.resolve();
  });
  expect(firstPosts.mock.lastCall?.[0]?.runframe_props.fsMap["playback/newer.circuit.json"]).toBe(
    snapshot,
  );
  const count = posted.mock.calls.length;
  expect(
    document.querySelector('[aria-label="Historical design"] [aria-label="Order"]'),
  ).toBeNull();
  await expect
    .element(screen.getByRole("combobox", { name: "Saved build" }))
    .toHaveValue("archive:newer");
  expect(historyFrames()[0]?.isConnected).toBe(true);
  await screen.getByRole("button", { name: "Back to live" }).click();
  expect(posted.mock.calls).toHaveLength(count);
  await screen.rerender(<CircuitPanel {...props} cwd="/another-workspace" />);
  await expect
    .element(screen.getByRole("group", { name: "Build history" }))
    .not.toBeInTheDocument();
});

it("reuses both rendered panes on a repeat seek, including after Live", async () => {
  setup();
  workspace.builds = [
    { id: "archive:first", at: 1, label: "Saved build", path: "first" },
    { id: "archive:second", at: 2, label: "Saved build", path: "second" },
    { id: "archive:third", at: 3, label: "Saved build", path: "third" },
    { id: "archive:disk", at: null, label: "Latest disk build", path: "disk" },
  ];
  const first = '[{"type":"pcb_board","pcb_board_id":"first"}]';
  const third = '[{"type":"pcb_board","pcb_board_id":"third"}]';
  let finishThird!: (text: string) => void;
  const read = vi.fn((path: string) => {
    if (path === "first") return Promise.resolve(first);
    if (path === "third")
      return new Promise<string>((resolve) => {
        finishThird = resolve;
      });
    return Promise.resolve(null);
  });
  workspace.read = read;
  await using screen = await render(<CircuitPanel {...props} split />, { router: false });
  const timeline = screen.getByRole("group", { name: "Build timeline" });
  await expect
    .element(timeline.getByRole("button", { name: "Live" }))
    .toHaveAttribute("aria-current", "step");
  expect(document.querySelectorAll('[aria-label="Build timeline"] button')).toHaveLength(4);
  const live = Array.from(document.querySelectorAll("iframe"));
  const livePreviewTop = live[0]!.getBoundingClientRect().top;
  await timeline.getByRole("button", { name: "Build 1" }).click();
  const historyFrames = () =>
    Array.from(
      document.querySelectorAll<HTMLIFrameElement>(
        '[aria-label="Historical design"]:not([hidden]) iframe',
      ),
    );
  await vi.waitFor(() => expect(historyFrames()).toHaveLength(2));
  const previous = historyFrames();
  expect(previous[0]!.getBoundingClientRect().top).toBeCloseTo(livePreviewTop, 0);
  using posted = vi.spyOn(previous[0]!.contentWindow!, "postMessage");
  await act(() => ready(previous[0]!));
  const payloads = () =>
    posted.mock.calls.flatMap(
      ([message]) => message?.runframe_props?.fsMap?.["playback/first.circuit.json"] ?? [],
    );
  await vi.waitFor(() => expect(payloads()).toEqual([first]));
  await timeline.getByRole("button", { name: "Build 3" }).click();
  await expect
    .element(timeline.getByRole("button", { name: "Build 3" }))
    .toHaveAttribute("aria-current", "step");
  await expect
    .element(screen.getByText("Loading saved build… Showing the previous build."))
    .toHaveClass("sr-only");
  expect(historyFrames()[0]).toBe(previous[0]);
  expect(historyFrames()[1]).toBe(previous[1]);
  expect(previous[0]!.getBoundingClientRect().top).toBeCloseTo(livePreviewTop, 0);
  expect(payloads()).toEqual([first]);
  expect(read.mock.calls.flat().filter((path) => path === "second")).toEqual([]);
  await act(() => finishThird(third));
  await vi.waitFor(() => expect(historyFrames()[0]).not.toBe(previous[0]));
  const replacement = historyFrames();
  expect(replacement).toHaveLength(2);
  expect(replacement[1]).not.toBe(previous[1]);
  using thirdPosts = vi.spyOn(replacement[0]!.contentWindow!, "postMessage");
  await act(() => ready(replacement[0]!));
  await vi.waitFor(() =>
    expect(thirdPosts.mock.lastCall?.[0]?.runframe_props).toMatchObject({
      mainComponentPath: "playback/third.circuit.json",
      fsMap: { "playback/third.circuit.json": third },
    }),
  );
  expect(payloads()).toEqual([first]);
  // Reopening the old build must not read bytes, navigate either frame, or rerun the viewer.
  const firstWindow = previous[0]!.contentWindow;
  const navigations = vi.fn();
  previous[0]!.addEventListener("load", navigations);
  await timeline.getByRole("button", { name: "Build 1" }).click();
  expect(historyFrames()).toEqual(previous);
  await expect.element(screen.getByText("Saved build · read-only")).toHaveClass("sr-only");
  await timeline.getByRole("button", { name: "Live" }).click();
  expect(historyFrames()).toHaveLength(0);
  expect(document.querySelectorAll("iframe")[0]).toBe(live[0]);
  expect(document.querySelectorAll("iframe")[1]).toBe(live[1]);
  await timeline.getByRole("button", { name: "Build 3" }).click();
  expect(historyFrames()).toEqual(replacement);
  await timeline.getByRole("button", { name: "Build 1" }).click();
  expect(historyFrames()).toEqual(previous);
  expect(previous[0]!.contentWindow).toBe(firstWindow);
  expect(navigations).not.toHaveBeenCalled();
  expect(read.mock.calls.flat()).toEqual(["first", "third"]);
  expect(payloads()).toEqual([first]);
});

it("keeps saved builds read-only and opens Placement on the original Live circuit", async () => {
  setup();
  workspace.builds = [{ id: "archive:saved", at: 1, label: "Saved build", path: "saved" }];
  workspace.read = async () => '[{"type":"pcb_board","pcb_board_id":"saved"}]';

  await using screen = await render(<CircuitPanel {...props} />, { router: false });
  const live = document.querySelector("iframe")!;
  using posted = vi.spyOn(live.contentWindow!, "postMessage");
  await act(() => ready(live));
  await vi.waitFor(() =>
    expect(posted.mock.lastCall?.[0]?.runframe_props?.mainComponentPath).toBe("index.tsx"),
  );
  await act(() => {
    rendered(live);
    send(live, { runframe_type: "runframe_event", runframe_event: { type: "run_completed" } });
  });

  const timeline = screen.getByRole("group", { name: "Build timeline" });
  await timeline.getByRole("button", { name: "Build 1" }).click();
  const historical = screen.getByRole("region", { name: "Historical primary view" });
  await expect.element(historical).toBeVisible();
  expect(historical.element().textContent).not.toContain("Placement");
  expect(historical.element().textContent).not.toContain("Order");

  await timeline.getByRole("button", { name: "Live" }).click();
  expect(document.querySelector("iframe")).toBe(live);
  const placement = screen.getByRole("button", { name: "Placement", exact: true });
  if (placement.query()) {
    await placement.click();
  } else {
    await screen.getByRole("button", { name: "More circuit views" }).click();
    await page.getByRole("menuitem", { name: "Placement", exact: true }).click();
  }
  await vi.waitFor(() =>
    expect(
      posted.mock.calls.some(([message]) => message.tscircuit_desktop_type === "get_circuit_json"),
    ).toBe(true),
  );
  const request = posted.mock.calls.find(
    ([message]) => message.tscircuit_desktop_type === "get_circuit_json",
  )![0];
  await act(() =>
    send(live, {
      tscircuit_desktop_type: "circuit_json",
      request_id: request.request_id,
      ok: true,
      circuit_json: [{ type: "pcb_board", pcb_board_id: "live-board" }],
    }),
  );
  const editor = screen.getByTestId("placement-input");
  await vi.waitFor(() => expect(editor.query()?.textContent).toContain("live-board"));
  expect(editor.element().textContent).not.toContain("saved");
  const editorNode = editor.element();
  await timeline.getByRole("button", { name: "Build 1" }).click();
  await expect.element(historical).toBeVisible();
  expect(historical.element().textContent).not.toContain("Placement");
  await timeline.getByRole("button", { name: "Live" }).click();
  await expect.element(editor).toBeVisible();
  expect(editor.element()).toBe(editorNode);
});

it("bounds retained viewers and rereads the mutable disk build", async () => {
  setup();
  const paths = ["first", "second", "third", "fourth", "disk"];
  workspace.builds = paths.map((path, index) => ({
    id: `archive:${path}`,
    at: path === "disk" ? null : index + 1,
    label: path,
    path,
  }));
  const read = vi.fn(async (path: string) => JSON.stringify([{ type: "pcb_board", id: path }]));
  workspace.read = read;
  await using screen = await render(<CircuitPanel {...props} />, { router: false });
  const picker = screen.getByRole("combobox", { name: "Saved build" });
  const choose = async (path: string) => {
    await picker.selectOptions(`archive:${path}`);
    await expect.element(screen.getByText("Saved build · read-only")).toHaveClass("sr-only");
  };

  for (const path of ["first", "second", "third", "first", "fourth"]) await choose(path);
  expect(document.querySelectorAll('[aria-label="Historical design"] iframe')).toHaveLength(3);
  await choose("second");
  await choose("disk");
  await choose("second");
  await choose("disk");

  expect(read.mock.calls.flat()).toEqual([
    "first",
    "second",
    "third",
    "fourth",
    "second",
    "disk",
    "disk",
  ]);
});

it("waits for saved builds to load, pauses and resumes playback, and refreshes history while open", async () => {
  setup();
  const build = (id: string): SavedCircuitBuild => ({
    id: `archive:${id}`,
    path: id,
    at: 1,
    label: id,
  });
  workspace.builds = [build("older"), build("newer")];
  let finishOlder!: (text: string) => void;
  workspace.read = (path) =>
    path === "older"
      ? new Promise((resolve) => {
          finishOlder = resolve;
        })
      : Promise.resolve('[{"type":"pcb_board"}]');
  using _timers = fakeTimers();
  // The panel reads its workspace props without route state.
  await using screen = await render(<CircuitPanel {...props} />, { router: false });
  const picker = screen.getByRole("combobox", { name: "Saved build" });
  await expect.element(picker).toHaveValue("live");
  await screen.getByRole("button", { name: "Play playback" }).click();
  await expect.element(picker).toHaveValue("archive:older");
  await act(() => vi.advanceTimersByTime(5_000));
  await expect.element(picker).toHaveValue("archive:older");
  await screen.getByRole("button", { name: "Pause playback" }).click();
  await act(async () => {
    finishOlder('[{"type":"pcb_board"}]');
  });
  await act(() => vi.advanceTimersByTime(5_000));
  await expect.element(picker).toHaveValue("archive:older");
  await screen.getByRole("button", { name: /(?:Play|Resume) playback/ }).click();
  await act(() => vi.advanceTimersByTime(1_000));
  await screen.rerender(<CircuitPanel {...props} workspaceMutationId="background-refresh" />);
  await act(() => vi.advanceTimersByTime(500));
  await expect.element(picker).toHaveValue("archive:newer");
  await screen.getByRole("button", { name: "Pause playback" }).click();
  workspace.builds = [
    build("older"),
    build("newer"),
    build("third"),
    build("fourth"),
    build("fifth"),
    build("sixth"),
  ];
  await act(() => vi.advanceTimersByTime(3_000));
  const timeline = screen.getByRole("group", { name: "Build timeline" });
  await expect.element(timeline.getByRole("button", { name: "Build 6" })).toBeVisible();
  await expect.element(picker).toHaveValue("archive:newer");
  await screen.getByRole("button", { name: /(?:Play|Resume) playback/ }).click();
  await act(() => vi.advanceTimersByTime(1_500));
  await expect.element(picker).toHaveValue("archive:third");
  await screen.getByRole("button", { name: "Back to live" }).click();
  await act(() => vi.advanceTimersByTime(5_000));
  await expect.element(picker).toHaveValue("live");
});
