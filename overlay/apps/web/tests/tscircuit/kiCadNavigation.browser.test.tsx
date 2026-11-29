import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectEntry, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import CircuitPanel from "../../src/tscircuit/CircuitPanel";
import { circuitTabFile } from "../../src/tscircuit/circuitSurface";
import { withFocusedKiCadFile } from "../../src/tscircuit/kiCadPrompt";

const { entries, read, refresh } = vi.hoisted(() => ({
  entries: [] as ProjectEntry[],
  read: vi.fn(),
  refresh: vi.fn(),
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
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({ src: "about:blank", sandbox: "allow-scripts", targetOrigin: "*" }),
}));

const thread = { environmentId: "pair-test", threadId: "pair-thread" } as ScopedThreadRef;
const board = "boards/Power Rev A.kicad_pcb";
const schematic = "boards/Instrument.kicad_sch";
const source = `(kicad_pcb (version 20241229) (generator "pcbnew")
  (footprint "R" (layer "F.Cu") (at 1 1)
    (path "/12abcd01-aaaa-bbbb-cccc-123456789012") (sheetfile "Instrument.kicad_sch"))
  (footprint "C" (layer "F.Cu") (at 2 2)
    (path "/sheet-id/symbol-id") (sheetfile "Child.kicad_sch")))`;

function Workspace(props: { revision: string }) {
  const path = useRightPanelStore((s) => circuitTabFile(s.byThreadKey[scopedThreadKey(thread)]!));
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
  const prompt = () => withFocusedKiCadFile("Change R1", thread);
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
