import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  ladderFrom,
  settledReport,
  stepAfterFailure,
} from "../../../src/tscircuit/batch/agentJobs.ts";

const chatModel = { instanceId: ProviderInstanceId.make("chat"), model: "chat-model" };
const tier = (id: string, maxAttempts: number) => ({
  id,
  label: id,
  instanceId: ProviderInstanceId.make("codex"),
  model: `${id}-model`,
  maxAttempts,
});

describe("ladderFrom", () => {
  it("starts at the named tier and keeps every tier above it", () => {
    const tiers = [tier("fast", 2), tier("mid", 1), tier("strong", 1)];

    expect(
      ladderFrom({ tiers, startTierId: undefined, chatModel })?.map((rung) => rung.id),
    ).toEqual(["fast", "mid", "strong"]);
    expect(ladderFrom({ tiers, startTierId: "mid", chatModel })?.map((rung) => rung.id)).toEqual([
      "mid",
      "strong",
    ]);
    expect(ladderFrom({ tiers, startTierId: "missing", chatModel })).toBeNull();
  });

  it("falls back to the chat's model for a project without tiers", () => {
    expect(ladderFrom({ tiers: [], startTierId: undefined, chatModel })).toEqual([
      { id: null, label: "Chat model", modelSelection: chatModel, maxAttempts: 2 },
    ]);
    expect(ladderFrom({ tiers: [], startTierId: "fast", chatModel })).toBeNull();
  });
});

describe("stepAfterFailure", () => {
  const ladder =
    ladderFrom({
      tiers: [tier("fast", 2), tier("strong", 1)],
      startTierId: undefined,
      chatModel,
    }) ?? [];

  it.each([
    [{ tierIndex: 0, attemptsAtTier: 1 }, { kind: "retry" }],
    [
      { tierIndex: 0, attemptsAtTier: 2 },
      { kind: "escalate", tierIndex: 1 },
    ],
    [{ tierIndex: 1, attemptsAtTier: 1 }, { kind: "give-up" }],
  ])("%j → %j", (position, step) => {
    expect(stepAfterFailure(ladder, position)).toEqual(step);
  });
});

describe("settledReport", () => {
  const job = (deviceId: string, outcome: "done" | "failed" | "stopped", tierLabel = "Fast") => ({
    deviceId,
    name: deviceId,
    outcome,
    tierLabel,
    attempts: 1,
    summary: outcome === "failed" ? "2 build errors" : null,
  });

  it("counts by outcome, says which tier finished what, and lists what did not pass", () => {
    const report = settledReport([
      job("a.circuit.tsx", "done"),
      job("b.circuit.tsx", "done", "Strong"),
      job("c.circuit.tsx", "failed", "Strong"),
      job("d.circuit.tsx", "stopped"),
    ]);

    expect(report.outcome).toBe("failed");
    expect(report.summary).toBe("Device agents: 2 passing, 1 failed, 1 stopped");
    expect(report.text).toContain("Fast 1, Strong 1");
    expect(report.text).toContain("- c.circuit.tsx (Strong, 1 attempts): 2 build errors");
    expect(report.text).toContain("- d.circuit.tsx (Fast, 1 attempts)");
    expect(report.text).not.toContain("- a.circuit.tsx");
  });

  it("is cancelled when everything was stopped, and completed when nothing failed", () => {
    expect(settledReport([job("a", "stopped")]).outcome).toBe("cancelled");
    expect(settledReport([job("a", "done"), job("b", "stopped")]).outcome).toBe("completed");
  });
});
