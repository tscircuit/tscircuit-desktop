import "../../src/index.css";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectEntry, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import CircuitPanel from "../../src/tscircuit/CircuitPanel";
import { circuitTabFile } from "../../src/tscircuit/circuitSurface";
import { withFocusedNativeDesignFile } from "../../src/tscircuit/nativeDesignPrompt";

const { entries, read, readAltium, list, refresh } = vi.hoisted(() => ({
  entries: [] as ProjectEntry[],
  read: vi.fn(),
  readAltium: vi.fn(),
  list: vi.fn(),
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
  readWorkspacePreviewDirectory: list,
}));
vi.mock(import("../../src/tscircuit/readAltiumFile"), () => ({ readAltiumFile: readAltium }));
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
  list.mockResolvedValue(null);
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

it("resolves case-mismatched Altium project references before opening documents", async () => {
  const project = "Amplifier.PrjPcb";
  const sheet = "Sheets/Driver.SchDoc";
  const board = "Layout/Rev A.PcbDoc";
  const files: Record<string, string> = {
    [project]:
      "[Design]\nVersion=1.0\n[Document1]\nDocumentPath=sheets\\driver.SCHDOC\n[Document2]\nDocumentPath=layout\\rev a.PCBDOC",
    [sheet]:
      "|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0\r\n|RECORD=4|LOCATION.X=40|LOCATION.Y=90|TEXT=Supply input\r\n",
    [board]: "|RECORD=Board|KIND=Protel_Advanced_PCB|VERSION=5.00\r\n",
  };
  entries.splice(
    0,
    entries.length,
    { path: "Sheets", kind: "directory" },
    { path: "Layout", kind: "directory" },
    ...Object.keys(files).map((path) => ({ path, kind: "file" as const })),
  );
  list.mockImplementation(async (_env, _cwd, directory: string) => ({
    entries: entries.filter(
      ({ path }) => path.slice(0, Math.max(0, path.lastIndexOf("/"))) === directory,
    ),
    truncated: false,
  }));
  readAltium.mockImplementation(async (_env, _cwd, path: string) => {
    const contents = files[path];
    if (contents === undefined) throw new Error("Workspace asset was not found.");
    return new TextEncoder().encode(contents).buffer;
  });
  useRightPanelStore.getState().openFile(thread, project);
  await page.viewport(960, 600);
  await using screen = await render(
    <main className="flex h-[560px] w-[920px] flex-col bg-background text-foreground">
      <h1 className="border-b px-4 py-3 text-sm font-medium">Amplifier · Altium project</h1>
      <Workspace revision="casing" />
    </main>,
    { router: false },
  );
  await screen.getByRole("button", { name: "sheets\\driver.SCHDOC", exact: true }).click();
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect
    .element(screen.getByText(/Supply input|Workspace asset was not found/).first())
    .toBeVisible();
  await page.screenshot({
    element: screen.container,
    path: "__screenshots__/altium-reference-case/result.png",
  });
  expect(withFocusedNativeDesignFile("inspect", thread)).toContain(JSON.stringify(sheet));
  await expect.element(screen.getByText(/Supply input/).first()).toBeVisible();
  await screen.getByRole("button", { name: "PCB", exact: true }).click();
  expect(withFocusedNativeDesignFile("inspect", thread)).toContain(JSON.stringify(board));
  await screen.getByRole("button", { name: "Schematic", exact: true }).click();
  expect(withFocusedNativeDesignFile("inspect", thread)).toContain(JSON.stringify(sheet));
});
