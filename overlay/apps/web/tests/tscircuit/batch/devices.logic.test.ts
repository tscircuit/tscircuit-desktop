import type { BatchDevice } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentSummary,
  agentWorkedMs,
  countByTier,
  countByFilter,
  deviceProblem,
  devicesAtStage,
  deviceStanding,
  formatDuration,
  pruneSelection,
  queryDevices,
  runDevices,
  selectionAfterClick,
  slugOf,
  tallyRules,
  tallyRun,
} from "../../../src/tscircuit/batch/devices.logic";

const build = (overrides: Partial<BatchDevice["build"]> = {}): BatchDevice["build"] => ({
  status: "passed",
  stale: false,
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  errorCount: 0,
  warningCount: 0,
  problems: [],
  failure: null,
  outputDirectory: null,
  image: null,
  imageRevision: null,
  board: null,
  componentCount: null,
  ...overrides,
});

const agent = (overrides: Partial<NonNullable<BatchDevice["agent"]>> = {}) => ({
  status: "working" as const,
  runId: "run-1",
  steps: [],
  tierId: "fast",
  tierLabel: "Fast",
  model: "small",
  attempts: 2,
  purpose: "Fix build",
  threadId: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: null,
  summary: null,
  activity: null,
  ...overrides,
});

const device = (id: string, overrides: Partial<BatchDevice> = {}): BatchDevice => ({
  id,
  name: id.replace(".circuit.tsx", ""),
  kind: "device",
  description: null,
  tags: [],
  quantity: null,
  hasBrief: false,
  planned: false,
  build: build(),
  agent: null,
  rules: [],
  panel: null,
  ...overrides,
});

const failed = build({
  status: "failed",
  errorCount: 3,
  problems: [{ kind: "pcb_trace_error", message: "Trace overlaps a pad" }],
});

describe("deviceStanding", () => {
  it.each([
    [device("a", { agent: agent(), build: failed }), "working"],
    [
      device("a", { agent: agent({ status: "checking" }), build: build({ status: "building" }) }),
      "working",
    ],
    [device("a", { build: build({ status: "building" }) }), "building"],
    [device("a", { build: build({ status: "queued" }) }), "queued"],
    [device("a", { planned: true, build: build({ status: "none" }) }), "planned"],
    [device("a", { build: build({ status: "none" }) }), "unbuilt"],
    [device("a", { build: build({ status: "cancelled" }) }), "unbuilt"],
    // A build its sources have moved past says nothing about the device as it is now.
    [device("a", { build: { ...failed, stale: true } }), "stale"],
    [device("a", { build: failed }), "failed"],
    [device("a", { rules: [{ ruleId: "holes", outcome: "fail", detail: null }] }), "failed"],
    [
      device("a", { rules: [{ ruleId: "holes", outcome: "waived", detail: "Too small" }] }),
      "passed",
    ],
    [device("a", { agent: agent({ status: "failed" }) }), "passed"],
  ])("%#: %s", (given, standing) => {
    expect(deviceStanding(given)).toBe(standing);
  });
});

describe("queryDevices", () => {
  const devices = [
    device("usb-hub.circuit.tsx", { tags: ["usb", "hub"], description: "Four ports" }),
    device("dial.circuit.tsx", { tags: ["input"], build: failed }),
    device("buzzer.circuit.tsx", {
      tags: ["usb"],
      planned: true,
      build: build({ status: "none" }),
    }),
    device("led.circuit.tsx", {
      rules: [{ ruleId: "holes", outcome: "fail", detail: "has 2 holes" }],
    }),
    // Still to be designed, but its agents gave up: it is no longer just waiting its turn.
    device("relay.circuit.tsx", {
      planned: true,
      build: build({ status: "none" }),
      agent: agent({ status: "failed" }),
    }),
  ];
  const all = { filter: "all", search: "", tags: [], sort: "name", failingRule: null } as const;
  const ids = (found: ReadonlyArray<BatchDevice>) => found.map((each) => each.id);

  it("puts each device in one group and counts them", () => {
    expect(countByFilter(devices)).toEqual({
      all: 5,
      attention: 3,
      progress: 0,
      planned: 1,
      passed: 1,
    });
    expect(ids(queryDevices(devices, { ...all, filter: "attention" }))).toEqual([
      "dial.circuit.tsx",
      "led.circuit.tsx",
      "relay.circuit.tsx",
    ]);
    expect(ids(queryDevices(devices, { ...all, filter: "planned" }))).toEqual([
      "buzzer.circuit.tsx",
    ]);
  });

  it("matches every search word against name, path, tags and description", () => {
    expect(ids(queryDevices(devices, { ...all, search: "usb four" }))).toEqual([
      "usb-hub.circuit.tsx",
    ]);
    expect(ids(queryDevices(devices, { ...all, tags: ["usb"] }))).toEqual([
      "buzzer.circuit.tsx",
      "usb-hub.circuit.tsx",
    ]);
  });

  it("narrows to the devices failing one rule", () => {
    expect(ids(queryDevices(devices, { ...all, failingRule: "holes" }))).toEqual([
      "led.circuit.tsx",
    ]);
  });

  it("orders by what needs attention first", () => {
    expect(ids(queryDevices(devices, { ...all, sort: "standing" }))).toEqual([
      "dial.circuit.tsx",
      "led.circuit.tsx",
      "relay.circuit.tsx",
      "buzzer.circuit.tsx",
      "usb-hub.circuit.tsx",
    ]);
  });
});

describe("selection", () => {
  const shown = ["a", "b", "c", "d"];

  it("toggles one device on a plain click", () => {
    const picked = selectionAfterClick({
      selected: new Set(["a"]),
      shown,
      clicked: "c",
      anchor: "a",
      range: false,
    });
    expect([...picked]).toEqual(["a", "c"]);
    expect([
      ...selectionAfterClick({ selected: picked, shown, clicked: "a", anchor: "c", range: false }),
    ]).toEqual(["c"]);
  });

  it("takes everything up to the last pick on a shift-click, in either direction", () => {
    const picked = selectionAfterClick({
      selected: new Set(["d"]),
      shown,
      clicked: "b",
      anchor: "d",
      range: true,
    });
    expect([...picked].toSorted()).toEqual(["b", "c", "d"]);
  });

  it("forgets devices that are gone", () => {
    expect([...pruneSelection(new Set(["a", "gone"]), [device("a")])]).toEqual(["a"]);
  });
});

describe("what a card says", () => {
  const rules = [{ id: "holes", title: "Four mounting holes" }];

  it("names the build's first error, then the rule a passing build fails", () => {
    expect(deviceProblem(device("a", { build: failed }), rules)).toBe(
      "Trace overlaps a pad (+2 more)",
    );
    expect(
      deviceProblem(
        device("a", { rules: [{ ruleId: "holes", outcome: "fail", detail: "has 2 holes" }] }),
        rules,
      ),
    ).toBe("Four mounting holes: has 2 holes");
    expect(deviceProblem(device("a"), rules)).toBeNull();
  });

  it("says where a device's agent is", () => {
    expect(agentSummary(device("a"))).toBeNull();
    expect(agentSummary(device("a", { agent: agent() }))).toBe("Fast · attempt 2");
    expect(agentSummary(device("a", { agent: agent({ status: "failed", attempts: 3 }) }))).toBe(
      "Agents gave up at Fast after 3 attempts",
    );
    expect(agentSummary(device("a", { agent: agent({ status: "done", attempts: 1 }) }))).toBe(
      "Done by Fast in 1 attempt",
    );
  });

  it("tallies each rule across devices", () => {
    const tallies = tallyRules([
      device("a", { rules: [{ ruleId: "holes", outcome: "pass", detail: null }] }),
      device("b", { rules: [{ ruleId: "holes", outcome: "fail", detail: "has 2" }] }),
      device("c", { rules: [{ ruleId: "holes", outcome: "waived", detail: "Too small" }] }),
    ]);
    expect(tallies.get("holes")).toEqual({ pass: 1, fail: 1, waived: 1 });
  });
});

describe("slugOf", () => {
  it.each([
    ["Sensor panel A", "sensor-panel-a"],
    ["  ×10 Amplifier!  ", "10-amplifier"],
    ["Módulo größe", "modulo-gro-e"],
    ["---", ""],
  ])("%s → %s", (title, slug) => {
    expect(slugOf(title)).toBe(slug);
  });
});

describe("a run of agents", () => {
  const step = (
    startedAt: string,
    overrides: Partial<NonNullable<BatchDevice["agent"]>["steps"][number]> = {},
  ) => ({
    tierId: "fast",
    tierLabel: "Fast",
    threadId: null,
    startedAt,
    finishedAt: null,
    outcome: "working" as const,
    problem: null,
    ...overrides,
  });
  const at = (minute: number, second = 0) =>
    `2026-01-01T00:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
  const devices = [
    device("late.circuit.tsx", { agent: agent({ steps: [step(at(5))] }) }),
    device("early.circuit.tsx", {
      agent: agent({ steps: [step(at(0), { finishedAt: at(1), outcome: "failed" }), step(at(2))] }),
    }),
    device("checked.circuit.tsx", { agent: agent({ status: "checking", steps: [step(at(1))] }) }),
    device("b.circuit.tsx", { agent: agent({ status: "queued" }) }),
    device("a.circuit.tsx", { agent: agent({ status: "queued" }) }),
    device("lost.circuit.tsx", { agent: agent({ status: "failed" }) }),
    device("made.circuit.tsx", { agent: agent({ status: "done" }) }),
    // Sent in an earlier run, or never sent: not this run's.
    device("before.circuit.tsx", { agent: agent({ status: "done", runId: "run-0" }) }),
    device("untouched.circuit.tsx"),
  ];
  const run = runDevices(devices, "run-1");
  const ids = (found: ReadonlyArray<BatchDevice>) => found.map((each) => each.id);

  it("counts only its own devices, by where each one's work stands", () => {
    expect(tallyRun(run)).toEqual({
      total: 7,
      working: 2,
      checking: 1,
      waiting: 2,
      gaveUp: 1,
      done: 1,
      stopped: 0,
    });
  });

  it("counts devices by the tier they are at, in the project's tier order", () => {
    const movedUp = device("up.circuit.tsx", {
      agent: agent({ tierId: "standard", tierLabel: "Standard" }),
    });
    expect(countByTier(runDevices([movedUp, ...devices], "run-1"), ["Fast", "Standard"])).toEqual([
      { label: "Fast", count: 7 },
      { label: "Standard", count: 1 },
    ]);
  });

  it("lists agents at work by how long their turn has run, and the rest by name", () => {
    expect(ids(devicesAtStage(run, "working"))).toEqual(["early.circuit.tsx", "late.circuit.tsx"]);
    expect(ids(devicesAtStage(run, "waiting"))).toEqual(["a.circuit.tsx", "b.circuit.tsx"]);
  });

  it("times a device's work from its first turn to its last one's end", () => {
    const worked = agent({
      status: "done",
      finishedAt: at(9),
      steps: [
        step(at(0), { finishedAt: at(1), outcome: "failed" }),
        step(at(2), { finishedAt: at(3, 30), outcome: "passed" }),
      ],
    });
    expect(agentWorkedMs(worked)).toBe(210_000);
    // Stopped while waiting: no turn, so no time worked.
    expect(agentWorkedMs(agent({ status: "stopped", finishedAt: at(9) }))).toBeNull();
    expect(agentWorkedMs(agent({ steps: [step(at(0))] }))).toBeNull();
  });

  it.each([
    [900, "0s"],
    [42_000, "42s"],
    [125_000, "2m 05s"],
    [3_780_000, "1h 03m"],
    [-5, "0s"],
  ])("writes %d ms as %s", (milliseconds, text) => {
    expect(formatDuration(milliseconds)).toBe(text);
  });
});
