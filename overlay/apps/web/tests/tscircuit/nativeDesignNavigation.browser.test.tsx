import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectEntry, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import CircuitPanel from "../../src/tscircuit/CircuitPanel";
import { circuitTabFile } from "../../src/tscircuit/circuitSurface";
import { withFocusedNativeDesignFile } from "../../src/tscircuit/nativeDesignPrompt";

const { entries, read, readAltium, refresh, archiveRead } = vi.hoisted(() => ({
  entries: [] as ProjectEntry[],
  read: vi.fn(),
  readAltium: vi.fn(),
  refresh: vi.fn(),
  archiveRead: vi.fn(),
}));
vi.mock(import("../../src/components/files/projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectEntriesQuery: () => ({
    data: { entries, truncated: false },
    error: null,
    isPending: false,
    refresh,
  }),
}));
vi.mock(import("../../src/tscircuit/projectFsMap"), async (original) => ({
  ...(await original()),
  readWorkspacePreviewFile: read,
  loadProjectFsMap: async () => ({
    fsMap: { "index.tsx": "export default () => <board />", "package.json": "{}" },
    hashedFiles: null,
    truncated: false,
  }),
  readBuiltCircuitJson: archiveRead,
}));
vi.mock(import("../../src/tscircuit/circuitBuildHistory"), () => ({
  loadCircuitBuildHistory: async () => [
    { id: "archive:old", at: 1, path: "old/circuit.json", label: "Saved build" },
  ],
}));
vi.mock(import("../../src/tscircuit/readAltiumFile"), () => ({ readAltiumFile: readAltium }));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({
    src: "about:blank",
    sandbox: "allow-scripts allow-same-origin",
    targetOrigin: "*",
  }),
}));

const thread = { environmentId: "pair-test", threadId: "pair-thread" } as ScopedThreadRef;
const board = "boards/Power Rev A.kicad_pcb";
const schematic = "boards/Instrument.kicad_sch";
const source = `(kicad_pcb (version 20241229) (generator "pcbnew")
  (footprint "R" (layer "F.Cu") (at 1 1)
    (path "/12abcd01-aaaa-bbbb-cccc-123456789012") (sheetfile "Instrument.kicad_sch"))
  (footprint "C" (layer "F.Cu") (at 2 2)
    (path "/sheet-id/symbol-id") (sheetfile "Child.kicad_sch")))`;

function Workspace(props: { revision: string; hidden?: boolean }) {
  const path = useRightPanelStore((s) => circuitTabFile(s.byThreadKey[scopedThreadKey(thread)]!));
  if (props.hidden) return null;
  return (
    <CircuitPanel
      environmentId={thread.environmentId}
      cwd="/project"
      relativePath={path ?? null}
      visible
      workspaceMutationId={props.revision}
      composerDraftTarget={{} as ComposerThreadTarget}
      threadRef={thread}
    />
  );
}

it("opens the companion native document, retargets chat and source, and hides missing companions", async () => {
  const setFiles = (...names: string[]) => {
    entries.splice(0, entries.length, ...names.map((path) => ({ path, kind: "file" as const })));
  };
  const prompt = () => withFocusedNativeDesignFile("Change R1", thread);
  const other = "boards/Other.kicad_sch";
  const child = "boards/Child.kicad_sch";
  const standard = "boards/Power Rev A.KICAD_SCH";
  setFiles(board, other, child);
  read.mockImplementation(async (_env, _cwd, path: string) => ({
    contents:
      path === board
        ? source
        : path.endsWith(".kicad_pro")
          ? "{}"
          : '(kicad_sch (version 20250114) (generator "eeschema") (lib_symbols) (text "SchematicOnly" (at 0 0 0)))',
  }));
  useRightPanelStore.getState().openFile(thread, board);
  // Mount the panel at the same store-backed file boundary as Desktop.
  await using screen = await render(<Workspace revision="initial" />, { router: false });
  const schTab = screen.getByRole("button", { name: "Schematic", exact: true });
  const pcbTab = screen.getByRole("button", { name: "PCB", exact: true });
  const frame = document.querySelector("iframe")!;
  const viewerMessage = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
    });
  await viewerMessage({
    runframe_type: "runframe_ready_to_receive",
    runframe_capabilities: ["show_header", "active_tab", "render_events"],
  });
  await expect.element(schTab).not.toBeInTheDocument();

  setFiles(board, schematic, other, child);
  await screen.rerender(<Workspace revision="added" />);
  await schTab.click();
  expect(prompt()).toContain(JSON.stringify(schematic));
  await expect.element(schTab).toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByText(/SchematicOnly/).first()).toBeVisible();
  await pcbTab.click();
  expect(prompt()).toContain(JSON.stringify(board));
  await expect.element(pcbTab).toHaveAttribute("aria-pressed", "true");

  setFiles(board, standard, schematic);
  await screen.rerender(<Workspace revision="same-stem" />);
  await expect.element(screen.getByText("Reading project files")).not.toBeInTheDocument();
  await viewerMessage({
    runframe_type: "runframe_event",
    runframe_event: { type: "active_tab_changed", tab: "schematic" },
  });
  expect(prompt()).toContain(JSON.stringify(standard));
  await pcbTab.click();
  setFiles(board, other);
  await screen.rerender(<Workspace revision="removed" />);
  await expect.element(schTab).not.toBeInTheDocument();
  expect(prompt()).toContain(JSON.stringify(board));

  const project = "boards/Power Rev A.kicad_pro";
  setFiles(board, project, standard);
  await act(() => useRightPanelStore.getState().openFile(thread, project));
  await schTab.click();
  expect(prompt()).toContain(JSON.stringify(standard));
});

it("opens a project sheet, retargets the prompt and refreshes native Altium changes in a worker", async () => {
  const project = "Amp.PrjPcb";
  const sheet = "Sheets/Driver.ScHdOc";
  const board = "Layout/Rev A.PcbDoc";
  let projectText =
    "[Design]\nVersion=1.0\n[Document1]\nDocumentPath=Sheets\\Driver.ScHdOc\n[Document2]\nDocumentPath=Layout\\Rev A.PcbDoc";
  let label = "Supply A";
  readAltium.mockImplementation(
    async (_env, _cwd, path: string) =>
      new TextEncoder().encode(
        path === project
          ? projectText
          : path === board
            ? "|RECORD=Board|KIND=Protel_Advanced_PCB|VERSION=5.00\r\n"
            : `|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\r\n|RECORD=4|LOCATION.X=40|LOCATION.Y=90|TEXT=${label}\r\n`,
      ).buffer,
  );
  entries.splice(
    0,
    entries.length,
    ...[sheet, board].map((path) => ({ path, kind: "file" as const })),
  );
  useRightPanelStore.getState().openFile(thread, project);
  await using screen = await render(<Workspace revision="project" />, { router: false });
  await screen.getByRole("button", { name: "Sheets\\Driver.ScHdOc" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Schematic", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  expect(withFocusedNativeDesignFile("change a label", thread)).toContain(JSON.stringify(sheet));
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByText(/Supply A/).first()).toBeVisible();
  label = "Supply B";
  await screen.rerender(<Workspace revision="edited" />);
  await expect.element(screen.getByText(/Supply B/).first()).toBeVisible();
  // Opening another document from Files starts in its layout even when Source was last chosen.
  await act(() => useRightPanelStore.getState().openFile(thread, board));
  await expect
    .element(screen.getByRole("button", { name: "PCB", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await act(() => useRightPanelStore.getState().openFile(thread, sheet));
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  expect(withFocusedNativeDesignFile("inspect", thread)).toContain(JSON.stringify(board));
  await expect
    .element(screen.getByRole("button", { name: "PCB", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  expect(withFocusedNativeDesignFile("inspect", thread)).toContain(JSON.stringify(sheet));

  projectText += "\n[Document3]\nDocumentPath=Power.SchDoc";
  await screen.rerender(<Workspace revision="another-sheet" />);
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Power.SchDoc" })).toBeVisible();
});

it("retains a paused TSX archive across native companion navigation and discards a delayed read", async () => {
  entries.splice(
    0,
    entries.length,
    ...[board, schematic].map((path) => ({ path, kind: "file" as const })),
  );
  read.mockImplementation(async (_env, _cwd, path: string) => ({
    contents:
      path === board
        ? source
        : '(kicad_sch (version 20250114) (generator "eeschema") (lib_symbols) (text "CompanionSource" (at 0 0 0)))',
  }));
  let finishOld!: (text: string) => void;
  const snapshot = '[{"type":"pcb_board","pcb_board_id":"frozen"}]';
  archiveRead
    .mockReset()
    .mockResolvedValue(snapshot)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    );
  useRightPanelStore.getState().openFile(thread, "index.tsx");
  // The same store-backed file boundary is used by the real Circuit surface.
  await using screen = await render(<Workspace revision="paused-archive" />, { router: false });
  await screen.getByRole("button", { name: "Play playback" }).click();
  await screen.getByRole("button", { name: "Pause playback" }).click();
  await expect.element(screen.getByText("Loading saved build…", { exact: true })).toBeVisible();
  // Files replaces the Circuit surface and unmounts its panel in Desktop.
  await screen.rerender(<Workspace revision="files" hidden />);
  await act(() => {
    useRightPanelStore.getState().openFile(thread, board);
  });
  await screen.rerender(<Workspace revision="native" />);
  await expect
    .element(screen.getByRole("group", { name: "Build history" }))
    .not.toBeInTheDocument();
  await act(async () => {
    finishOld('[{"type":"pcb_board","pcb_board_id":"stale"}]');
  });
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  expect(withFocusedNativeDesignFile("Edit this", thread)).toContain(JSON.stringify(schematic));
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByText(/CompanionSource/).first()).toBeVisible();
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  expect(withFocusedNativeDesignFile("Edit this", thread)).toContain(JSON.stringify(board));
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await screen.rerender(<Workspace revision="files-again" hidden />);
  await act(() => {
    useRightPanelStore.getState().openFile(thread, "index.tsx");
  });
  await screen.rerender(<Workspace revision="restored" />);
  await expect
    .element(screen.getByRole("combobox", { name: "Saved build" }))
    .toHaveValue("archive:old");
  const live = document.querySelector<HTMLIFrameElement>(
    '[aria-label="Primary circuit view"] iframe',
  )!;
  using livePosts = vi.spyOn(live.contentWindow!, "postMessage");
  const ready = (frame: HTMLIFrameElement) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          runframe_type: "runframe_ready_to_receive",
          runframe_capabilities: ["show_header", "active_tab", "render_events"],
        },
      }),
    );
  await act(() => ready(live));
  const historical = document.querySelector<HTMLIFrameElement>(
    '[aria-label="Historical primary view"] iframe',
  )!;
  using historyPosts = vi.spyOn(historical.contentWindow!, "postMessage");
  await act(() => ready(historical));
  await vi.waitFor(() =>
    expect(historyPosts.mock.lastCall?.[0]?.runframe_props.fsMap["playback/old/circuit.json"]).toBe(
      snapshot,
    ),
  );
  expect(historyPosts.mock.lastCall?.[0]?.runframe_props.activeTab).toBe("schematic");
  expect(livePosts.mock.calls.some(([data]) => data?.runframe_props?.fsMap)).toBe(false);
  expect(withFocusedNativeDesignFile("Edit this", thread)).toBe("Edit this");
  expect(circuitTabFile(useRightPanelStore.getState().byThreadKey[scopedThreadKey(thread)]!)).toBe(
    "index.tsx",
  );
  await screen.getByRole("button", { name: "Back to live" }).click();
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByText(/export default/).first()).toBeVisible();
});
