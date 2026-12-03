import { beforeEach, expect, it, vi } from "vite-plus/test";

const workspace = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrites: false,
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), () => ({
  executeAtomQuery: async (_registry: unknown, query: { input: { directoryPath: string } }) => ({
    _tag: "Success",
    value: {
      entries: [...workspace.files.keys()]
        .filter((path) => path.startsWith(query.input.directoryPath + "/"))
        .map((path) => ({ path, kind: "file" })),
    },
  }),
  runAtomCommand: async (_registry: unknown, _command: unknown, query: {
    input: { relativePath: string; contents: string };
  }) => {
    if (workspace.failWrites) return { _tag: "Failure" };
    workspace.files.set(query.input.relativePath, query.input.contents);
    return { _tag: "Success" };
  },
}));
vi.mock(import("~/rpc/atomRegistry"), () => ({ appAtomRegistry: {} }));
vi.mock(import("~/state/projects"), () => ({
  projectEnvironment: { listEntries: (query: unknown) => query, writeFile: {} },
}));
vi.mock(import("~/state/filesystem"), () => ({ filesystemEnvironment: {} }));
vi.mock(import("../../src/tscircuit/projectFsMap"), () => ({
  readBuiltCircuitJson: async (_environment: unknown, _cwd: string, path: string) =>
    workspace.files.get(path) ?? null,
}));

import type { EnvironmentId } from "@t3tools/contracts";
import {
  buildsForView, listArchivedBuilds, rememberBuild, saveTimelineBuild, useTimelineStore,
} from "../../src/tscircuit/timelineBuilds";

const project = {
  environmentId: "test" as EnvironmentId,
  cwd: "/workspace",
  entryFile: "boards/power.circuit.tsx",
};
const scope = JSON.stringify([project.environmentId, project.cwd, project.entryFile]);
const circuit = (width: number, name = "R1") => JSON.stringify([
  { type: "pcb_board", width, height: 10 },
  { type: "source_component", name },
]);

beforeEach(() => {
  workspace.files.clear();
  workspace.failWrites = false;
  useTimelineStore.setState({ builds: [] });
});

it("restores every changed snapshot after memory is cleared and isolates circuit files", async () => {
  const first = rememberBuild(scope, circuit(5))!;
  const second = rememberBuild(scope, circuit(5, "R2"))!;
  const third = rememberBuild(scope, circuit(7))!;
  await Promise.all([first, second, third].map((build) => saveTimelineBuild({ ...project, build })));
  expect(workspace.files.size).toBe(3);
  useTimelineStore.setState({ builds: [] });
  const restore = (entryFile: string) => listArchivedBuilds({
    ...project, entryFile, outputPath: null, cached: new Map(), signal: new AbortController().signal,
  });
  const restored = await restore(project.entryFile);
  expect(restored).toHaveLength(3);
  expect(restored.map((build) => workspace.files.get(build.id)))
    .toEqual([circuit(5), circuit(5, "R2"), circuit(7)]);
  expect(buildsForView(restored, "pcb")).toHaveLength(2);
  expect(await restore("other.tsx")).toEqual([]);
  await saveTimelineBuild({ ...project, build: third });
  expect(workspace.files.size).toBe(3);
});

it("saves a build even when it exceeds the session memory limit", async () => {
  const text = JSON.stringify([{ type: "pcb_board", width: 5 },
    { type: "source_project_metadata", data: "x".repeat(16 * 1024 * 1024) }]);
  const build = rememberBuild(scope, text);
  expect(build).not.toBeNull();
  expect(useTimelineStore.getState().builds).toHaveLength(0);
  await saveTimelineBuild({ ...project, build: build! });
  expect([...workspace.files.values()]).toEqual([text]);
});

it("reports write failure and permits retrying the same completed build", async () => {
  const build = rememberBuild(scope, circuit(5))!;
  workspace.failWrites = true;
  await expect(saveTimelineBuild({ ...project, build })).rejects.toThrow("Could not save");
  workspace.failWrites = false;
  await saveTimelineBuild({ ...project, build });
  expect(workspace.files.size).toBe(1);
});

it("ignores generated identifiers and element ordering when filtering visual keyframes", () => {
  const drawing = (id: string, x: number) => JSON.stringify([
    { type: "schematic_component", schematic_component_id: id, source_component_id: "source-" + id,
      center: { x, y: 0 }, symbol_name: "resistor" },
    { type: "schematic_trace", schematic_trace_id: "trace-" + id,
      edges: [{ from: { x: 0, y: 0 }, to: { x: 2, y: 0 } }] },
  ]);
  const first = rememberBuild(scope, drawing("first", 0))!;
  const identifiersOnly = rememberBuild(scope, drawing("regenerated", 0))!;
  const moved = rememberBuild(scope, drawing("moved", 2))!;
  const reverted = rememberBuild(scope, drawing("reverted", 0))!;
  expect(buildsForView([first, identifiersOnly, moved, reverted], "schematic"))
    .toEqual([first, moved, reverted]);
});
