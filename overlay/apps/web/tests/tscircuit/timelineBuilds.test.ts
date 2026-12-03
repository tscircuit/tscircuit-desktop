import { beforeEach, expect, it, vi } from "vite-plus/test";

const workspace = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failWrites: false,
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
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
    query: {
      input: { relativePath: string; contents: string };
    },
  ) => {
    if (workspace.failWrites) return { _tag: "Failure" };
    workspace.files.set(query.input.relativePath, query.input.contents);
    return { _tag: "Success" };
  },
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/state/projects", () => ({
  projectEnvironment: { listEntries: (query: unknown) => query, writeFile: {} },
}));
vi.mock("~/state/filesystem", () => ({ filesystemEnvironment: {} }));
vi.mock("../../src/tscircuit/projectFsMap", () => ({
  readBuiltCircuitJson: async (_environment: unknown, _cwd: string, path: string) =>
    workspace.files.get(path) ?? null,
}));

import type { EnvironmentId } from "@t3tools/contracts";
import {
  buildsForView,
  listArchivedBuilds,
  rememberBuild,
  saveTimelineBuild,
  useTimelineStore,
} from "../../src/tscircuit/timelineBuilds";

const project = {
  environmentId: "test" as EnvironmentId,
  cwd: "/workspace",
  entryFile: "boards/power.circuit.tsx",
};
const scope = JSON.stringify([project.environmentId, project.cwd, project.entryFile]);
const circuit = (width: number, name = "R1") =>
  JSON.stringify([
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
  await Promise.all(
    [first, second, third].map((build) => saveTimelineBuild({ ...project, build })),
  );
  expect(workspace.files.size).toBe(3);
  useTimelineStore.setState({ builds: [] });
  const restore = (entryFile: string) =>
    listArchivedBuilds({
      ...project,
      entryFile,
      outputPath: null,
      cached: new Map(),
      signal: new AbortController().signal,
    });
  const restored = await restore(project.entryFile);
  expect(restored).toHaveLength(3);
  expect(restored.map((build) => workspace.files.get(build.id))).toEqual([
    circuit(5),
    circuit(5, "R2"),
    circuit(7),
  ]);
  expect(buildsForView(restored, "pcb")).toHaveLength(2);
  expect(await restore("other.tsx")).toEqual([]);
  await saveTimelineBuild({ ...project, build: third });
  expect(workspace.files.size).toBe(3);
});

it("saves a build even when it exceeds the session memory limit", async () => {
  const text = JSON.stringify([
    { type: "pcb_board", width: 5 },
    { type: "source_project_metadata", data: "x".repeat(16 * 1024 * 1024) },
  ]);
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
  const drawing = (id: string, x: number) =>
    JSON.stringify([
      {
        type: "schematic_component",
        schematic_component_id: id,
        source_component_id: "source-" + id,
        center: { x, y: 0 },
        symbol_name: "resistor",
      },
      {
        type: "schematic_trace",
        schematic_trace_id: "trace-" + id,
        edges: [{ from: { x: 0, y: 0 }, to: { x: 2, y: 0 } }],
      },
    ]);
  const first = rememberBuild(scope, drawing("first", 0))!;
  const identifiersOnly = rememberBuild(scope, drawing("regenerated", 0))!;
  const moved = rememberBuild(scope, drawing("moved", 2))!;
  const reverted = rememberBuild(scope, drawing("reverted", 0))!;
  expect(buildsForView([first, identifiersOnly, moved, reverted], "schematic")).toEqual([
    first,
    moved,
    reverted,
  ]);
});

it("filters nonvisual schematic changes from both session and restored history without discarding builds", async () => {
  const drawing = (revision: number, visible: Record<string, unknown> = {}) =>
    JSON.stringify([
      { type: "pcb_board", width: 10 + revision, height: 10 },
      {
        type: "schematic_group",
        schematic_group_id: "group-" + revision,
        center: { x: revision, y: 0 },
        width: 10 + revision,
        height: 10,
        name: "Hidden group " + revision,
        show_boundary: false,
      },
      {
        type: "schematic_component",
        schematic_component_id: "resistor-" + revision,
        center: { x: 0, y: 0 },
        size: { width: 1, height: 0.5 },
        symbol_name: "boxresistor_right",
        symbol_display_value: "1k",
        ...visible,
      },
      {
        type: "schematic_trace",
        schematic_trace_id: "trace-" + revision,
        subcircuit_connectivity_map_key: "generated-net-" + revision,
        edges: [{ from: { x: 0, y: 0 }, to: { x: 2, y: 0 } }],
        junctions: [],
      },
    ]);
  const texts = [
    drawing(0),
    drawing(1),
    drawing(2, { symbol_display_value: "2k" }),
    drawing(3),
    drawing(4, { center: { x: 2, y: 0 } }),
  ];
  const builds = texts.map((text) => rememberBuild(scope, text)!);
  expect(buildsForView(builds, "schematic")).toEqual([builds[0], builds[2], builds[3], builds[4]]);
  expect(buildsForView(builds, "pcb")).toEqual(builds);
  await Promise.all(builds.map((build) => saveTimelineBuild({ ...project, build })));
  useTimelineStore.setState({ builds: [] });
  const restored = await listArchivedBuilds({
    ...project,
    outputPath: null,
    cached: new Map(),
    signal: new AbortController().signal,
  });
  expect(restored.map((build) => workspace.files.get(build.id))).toEqual(texts);
  expect(
    buildsForView(restored, "schematic").map((build) => workspace.files.get(build.id)),
  ).toEqual([texts[0], texts[2], texts[3], texts[4]]);
});

it("retains visible group boundaries, labels, wires, junctions, removals and reverts", () => {
  const group = {
    type: "schematic_group",
    center: { x: 0, y: 0 },
    width: 10,
    height: 10,
    show_boundary: true,
    name: "Power",
  };
  const trace = {
    type: "schematic_trace",
    edges: [{ from: { x: 0, y: 0 }, to: { x: 2, y: 0 } }],
    junctions: [],
  };
  const texts = [
    [group, trace],
    [{ ...group, name: "Input" }, trace],
    [{ ...group, width: 12 }, trace],
    [group, { ...trace, edges: [{ from: { x: 0, y: 0 }, to: { x: 3, y: 0 } }] }],
    [group, { ...trace, junctions: [{ x: 1, y: 0 }] }],
    [],
    [group, trace],
  ].map((elements) => JSON.stringify(elements));
  const builds = texts.map((text) => rememberBuild(scope, text)!);
  expect(buildsForView(builds, "schematic")).toEqual(builds);
});
