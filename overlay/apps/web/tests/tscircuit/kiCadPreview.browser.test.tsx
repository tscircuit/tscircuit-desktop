import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import { useRightPanelStore } from "../../src/rightPanelStore";
import { withFocusedNativeDesignFile } from "../../src/tscircuit/nativeDesignPrompt";
import { useNativeDesignPreview } from "../../src/tscircuit/useNativeDesignPreview";

const { readFile } = vi.hoisted(() => ({ readFile: vi.fn() }));
vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({ readWorkspacePreviewFile: readFile }));

const environmentId = "local" as EnvironmentId;
const path = "draft/Board.kicad_pcb";
const text = (label: string) => `(kicad_pcb (version 20241229) (generator "pcbnew")
  (gr_text "${label}" (at 0 0) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15)))))`;

function Preview(props: { path: string; revision?: string }) {
  const data = useNativeDesignPreview({
    environmentId,
    cwd: "/project",
    relativePath: props.path,
    visible: true,
    workspaceMutationId: props.revision ?? null,
  });
  return (
    <output>
      {data?.error ?? data?.viewerFiles?.fsMap[data.viewerFiles.mainComponentPath] ?? ""}
    </output>
  );
}

it("reconverts native edits in the worker and recovers from missing or malformed sources", async () => {
  readFile.mockReset().mockResolvedValue({ contents: text("REV_A") });
  // This hook reads a workspace file independently of the route.
  await using screen = await render(<Preview path={path} />, { router: false });
  const output = screen.getByRole("status");
  await expect.element(output).toMatchTextContent(/REV_A/);
  readFile.mockResolvedValue({ contents: text("REV_B") });
  await screen.rerender(<Preview path={path} revision="agent-edit" />);
  await expect.element(output).toMatchTextContent(/REV_B/);
  readFile.mockResolvedValue({ exists: false });
  await screen.rerender(<Preview path="other.kicad_pcb" />);
  await expect.element(output).toMatchTextContent(/Couldn’t find other\.kicad_pcb/);
  readFile.mockResolvedValue({ truncated: true });
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(output).toMatchTextContent(/exceeds the 32 MiB preview limit/);
  readFile.mockResolvedValue({ contents: "invalid" });
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(output).toMatchTextContent(/invalid/);
  readFile.mockResolvedValue({ contents: text("RECOVERED") });
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(output).toMatchTextContent(/RECOVERED/);
});

it("targets the open native file only in the chat that is showing it", () => {
  const ref = { environmentId, threadId: "edit-board" as ThreadId };
  const store = useRightPanelStore.getState();
  store.openFile(ref, path);
  expect(withFocusedNativeDesignFile("Move J1", ref)).toContain(path);
  expect(withFocusedNativeDesignFile("Move J1", ref)).toContain("native KiCad file");
  expect(
    withFocusedNativeDesignFile("Explain this", { ...ref, threadId: "other" as ThreadId }),
  ).toBe("Explain this");
  store.openFile(ref, "other.kicad_sch");
  expect(withFocusedNativeDesignFile("Change R1", ref)).toContain("other.kicad_sch");
  expect(withFocusedNativeDesignFile("Change R1", ref)).not.toContain(path);
  store.openFile(ref, "index.tsx");
  expect(withFocusedNativeDesignFile("Change R1", ref)).toBe("Change R1");
});
