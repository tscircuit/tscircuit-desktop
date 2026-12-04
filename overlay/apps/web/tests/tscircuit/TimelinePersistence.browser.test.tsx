import "~/index.css";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";

const workspace = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrites: false,
  cacheBytes: Number.POSITIVE_INFINITY,
  write: vi.fn<(path: string, contents: string) => Promise<boolean>>(),
  read: vi.fn<(path: string) => Promise<string | null>>(),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  executeAtomQuery: async (_registry: unknown, query: { input: { directoryPath: string } }) => ({
    _tag: "Success",
    value: {
      entries: [...workspace.files.keys()]
        .filter((path) => path.startsWith(query.input.directoryPath + "/"))
        .map((path) => ({ path, kind: "file" })),
    },
  }),
  runAtomCommand: async (
    _registry: unknown,
    _command: unknown,
    query: { input: { relativePath: string; contents: string } },
  ) => ({
    _tag: (await workspace.write(query.input.relativePath, query.input.contents))
      ? "Success"
      : "Failure",
  }),
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/state/projects", () => ({
  projectEnvironment: { listEntries: (query: unknown) => query, writeFile: {} },
}));
vi.mock("~/state/filesystem", () => ({ filesystemEnvironment: {} }));
vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({
  readBuiltCircuitJson: async (_environment: unknown, _cwd: string, path: string) =>
    workspace.read(path),
}));
vi.mock(import("../../src/tscircuit/viewerFrame"), () => ({
  viewerFrame: () => ({
    src: "about:blank",
    sandbox: "allow-scripts allow-same-origin",
    targetOrigin: "*",
  }),
}));
vi.mock(import("~/lib/lruCache"), async (original) => {
  const { LRUCache } = await original();
  return {
    LRUCache: class<T> extends LRUCache<T> {
      constructor(entries: number, bytes: number) {
        super(entries, Math.min(bytes, workspace.cacheBytes));
      }
    },
  };
});

import { toastManager } from "~/components/ui/toast";
import { BuildTimeline, useRecordTimelineBuild } from "../../src/tscircuit/BuildTimeline";
import { listArchivedBuilds, useTimelineStore } from "../../src/tscircuit/timelineBuilds";
import type { CompletedViewerRun } from "../../src/tscircuit/runframeMessages";

const project = {
  environmentId: "test" as EnvironmentId,
  cwd: "/history",
  entryFile: "power.circuit.tsx",
};
const scope = JSON.stringify([project.environmentId, project.cwd, project.entryFile]);
const circuit = (width: number) => JSON.stringify([{ type: "pcb_board", width, height: 10 }]);
function setup() {
  workspace.files.clear();
  workspace.failWrites = false;
  workspace.cacheBytes = Number.POSITIVE_INFINITY;
  workspace.read.mockReset().mockImplementation(async (path) => workspace.files.get(path) ?? null);
  workspace.write.mockReset().mockImplementation(async (path, text) => {
    if (workspace.failWrites) return false;
    workspace.files.set(path, text);
    return true;
  });
  useTimelineStore.setState({ builds: [] });
}
function send(frame: HTMLIFrameElement, data: unknown) {
  window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
}
function Recorder({ source }: { source: CompletedViewerRun | null }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  useRecordTimelineBuild({ ...project, scope, source, frameRef, targetOrigin: "*" });
  return (
    <iframe ref={frameRef} src="about:blank" sandbox="allow-same-origin" title="Completed build" />
  );
}

it("retries a failed save when the same build completes through the normal recorder and restores it after reopening", async () => {
  setup();
  workspace.failWrites = true;
  using notices = vi.spyOn(toastManager, "add");
  // The real recorder receives the live viewer's completed-run data without a route.
  await using screen = await render(<Recorder source={null} />, { router: false });
  const frame = screen.getByTitle("Completed build").element() as HTMLIFrameElement;
  using posts = vi.spyOn(frame.contentWindow!, "postMessage");
  const complete = async (rebuilds: number) => {
    const source = {
      file: project.entryFile,
      mainComponentPath: project.entryFile,
      fsMap: { [project.entryFile]: "export default () => <board />" },
      rebuilds,
    };
    await screen.rerender(<Recorder source={source} />);
    const requests = () =>
      posts.mock.calls.filter(([m]) => m.tscircuit_desktop_type === "get_circuit_json");
    await vi.waitFor(() => expect(requests()).toHaveLength(rebuilds));
    await act(() =>
      send(frame, {
        tscircuit_desktop_type: "circuit_json",
        request_id: requests().at(-1)![0].request_id,
        ok: true,
        circuit_json: JSON.parse(circuit(5)),
      }),
    );
  };
  await complete(1);
  await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(1));
  expect(workspace.write).toHaveBeenCalledTimes(1);
  expect(workspace.files.size).toBe(0);
  const first = useTimelineStore.getState().builds[0]!;
  workspace.failWrites = false;
  await complete(2);
  await vi.waitFor(() => expect(workspace.files.size).toBe(1));
  expect(workspace.write).toHaveBeenCalledTimes(2);
  expect(useTimelineStore.getState().builds.map((build) => build.id)).toEqual([first.id]);
  await complete(3);
  await vi.waitFor(() =>
    expect(workspace.read).toHaveBeenCalledWith([...workspace.files.keys()][0]),
  );
  expect(workspace.write).toHaveBeenCalledTimes(2);
  expect(workspace.files.size).toBe(1);
  useTimelineStore.setState({ builds: [] });
  const restored = await listArchivedBuilds({
    ...project,
    outputPath: null,
    cached: new Map(),
    signal: new AbortController().signal,
  });
  expect(restored).toHaveLength(1);
  expect(workspace.files.get(restored[0]!.id)).toBe(circuit(5));
});

it("evicts playback text under its memory budget and reloads an evicted snapshot from disk", async () => {
  setup();
  workspace.cacheBytes = 200;
  const steps = Array.from({ length: 6 }, (_, i) => {
    const id = "archive:" + i;
    workspace.files.set(id, circuit(i + 1));
    return { id, at: i * 1000, fingerprints: { pcb: String(i), schematic: null } };
  });
  // Playback has no route; shrink the real LRU's budget to exercise eviction with small fixtures.
  await using screen = await render(
    <BuildTimeline
      id="bounded"
      open
      cwd={project.cwd}
      environmentId={project.environmentId}
      steps={steps}
      screen="pcb"
    />,
    { router: false },
  );
  const slider = screen.getByRole("slider", { name: "Scrub builds" }).element() as HTMLInputElement;
  const watch = (frame: HTMLIFrameElement) => vi.spyOn(frame.contentWindow!, "postMessage");
  const watched = new Map<HTMLIFrameElement, ReturnType<typeof watch>>();
  const finishPending = async () => {
    const pending = document.querySelector<HTMLElement>('[data-preview-status="loading"]');
    if (!pending) return;
    const id = pending.dataset.buildId!;
    const frame = pending.querySelector("iframe")!;
    let posts = watched.get(frame);
    if (!posts) {
      posts = watch(frame);
      watched.set(frame, posts);
      await act(() =>
        send(frame, {
          runframe_type: "runframe_ready_to_receive",
          runframe_capabilities: ["show_header", "active_tab", "render_events"],
        }),
      );
    }
    const path = `timeline-${encodeURIComponent(id)}.circuit.json`;
    await vi.waitFor(() =>
      expect(
        posts!.mock.calls.some(
          ([m]) => m.runframe_props?.fsMap?.[path] === workspace.files.get(id),
        ),
      ).toBe(true),
    );
    await act(() =>
      send(frame, {
        runframe_type: "runframe_event",
        runframe_event: {
          type: "render_finished",
          circuit_json_element_counts: { pcb_board: 1 },
        },
      }),
    );
    await vi.waitFor(() =>
      expect(pending.dataset.buildId !== id || pending.dataset.previewStatus !== "loading").toBe(
        true,
      ),
    );
  };
  await finishPending();
  for (const target of [0, 2, 4, 0]) {
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        slider,
        String(target),
      );
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!document.querySelector('[data-preview-status="loading"]')) break;
      await finishPending();
    }
    expect(
      document.querySelector<HTMLElement>("[data-build-id]:not([inert])")?.dataset.buildId,
    ).toBe("archive:" + target);
    expect(
      document.querySelectorAll('iframe[title="Saved build preview"]').length,
    ).toBeLessThanOrEqual(2);
  }
  expect(workspace.read.mock.calls.filter(([id]) => id === "archive:0")).toHaveLength(2);
  expect(watched.size).toBe(2);
});
