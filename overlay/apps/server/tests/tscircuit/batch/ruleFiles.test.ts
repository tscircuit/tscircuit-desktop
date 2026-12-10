import { describe, expect, it } from "@effect/vitest";

import {
  describeRule,
  parseCheckOutput,
  ruleAppliesTo,
} from "../../../src/tscircuit/batch/ruleFiles.ts";

describe("describeRule", () => {
  it("reads a rule from its files", () => {
    const rule = describeRule({
      id: "min-trace",
      definition: JSON.stringify({
        title: "Traces at least 0.15 mm",
        scope: { kind: "tags", tags: ["jlc"] },
        waivers: [{ deviceId: "rf.circuit.tsx", reason: "Impedance matched." }],
        owner: "kept elsewhere",
      }),
      requirement: "No trace is thinner than 0.15 mm.\n",
      hasCheck: true,
      checkFailure: null,
    });

    expect(rule).toEqual({
      id: "min-trace",
      title: "Traces at least 0.15 mm",
      requirement: "No trace is thinner than 0.15 mm.",
      scope: { kind: "tags", tags: ["jlc"] },
      hasCheck: true,
      checkFailure: null,
      waivers: [{ deviceId: "rf.circuit.tsx", reason: "Impedance matched." }],
    });
  });

  it("treats a rule without a readable definition as one for every device", () => {
    expect(
      describeRule({
        id: "holes",
        definition: "{ not json",
        requirement: null,
        hasCheck: false,
        checkFailure: null,
      }),
    ).toMatchObject({ title: "holes", requirement: "", scope: { kind: "all" }, waivers: [] });
  });
});

describe("ruleAppliesTo", () => {
  const device = { id: "a.circuit.tsx", tags: ["sensor", "jlc"] };

  it.each([
    [{ kind: "all" } as const, true],
    [{ kind: "tags", tags: ["jlc", "rf"] } as const, true],
    [{ kind: "tags", tags: ["rf"] } as const, false],
    [{ kind: "devices", deviceIds: ["a.circuit.tsx"] } as const, true],
    [{ kind: "devices", deviceIds: ["b.circuit.tsx"] } as const, false],
  ])("%j → %s", (scope, applies) => {
    expect(ruleAppliesTo(scope, device)).toBe(applies);
  });
});

describe("parseCheckOutput", () => {
  it("reads marked result lines and nothing a check printed itself", () => {
    const results = parseCheckOutput(
      [
        "checking a…",
        '@@tscircuit-batch-check {"ruleId":"holes","deviceId":"a.circuit.tsx","problems":[]}',
        '{"ruleId":"holes","deviceId":"printed-by-a-check.tsx","problems":["ignored"]}',
        '@@tscircuit-batch-check {"ruleId":"holes","deviceId":"b.circuit.tsx","problems":["has 2 holes"," needs 4 "]}',
        '@@tscircuit-batch-check {"ruleId":"broken","failure":"check.ts has no default export function."}',
        "@@tscircuit-batch-check not json",
      ].join("\n"),
    );

    expect([...(results.found.get("holes") ?? [])]).toEqual([
      ["a.circuit.tsx", null],
      ["b.circuit.tsx", "has 2 holes; needs 4"],
    ]);
    expect([...results.failures]).toEqual([["broken", "check.ts has no default export function."]]);
  });
});
