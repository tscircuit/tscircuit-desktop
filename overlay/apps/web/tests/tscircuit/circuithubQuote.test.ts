import { describe, expect, it } from "vite-plus/test";
import {
  chooseCircuithubWorkspace,
  isCircuithubPriceReady,
  mergeCircuithubResults,
  readCircuithubQuantity,
  quotePrice,
} from "../../src/tscircuit/circuithubQuote";

describe("CircuitHub quote inputs", () => {
  it.each(["1", "5", "75", "100000", " 25 "])("accepts a single board quantity: %s", (text) => {
    expect(readCircuithubQuantity(text)).toBe(Number(text));
  });
  it.each(["", "0", "-1", "1.5", "1,", "1,5", "5,5", "1e3", "100001"])(
    "rejects an invalid or multiple quantity: %s",
    (text) => expect(readCircuithubQuantity(text)).toBeNull(),
  );
  it("formats the quote in its stated currency", () => {
    expect(quotePrice("125.50", "USD")).toContain("125.50");
    expect(quotePrice("not available", "USD")).toBe("not available USD");
  });
});

describe("CircuitHub price readiness", () => {
  it.each([
    { camReady: false, status: "complete", ready: false },
    { camReady: true, status: "pending", ready: false },
    { camReady: true, status: "processing", ready: false },
    { camReady: true, status: "", ready: false },
    { camReady: true, status: "unknown_future_status", ready: false },
    { camReady: true, status: "complete", ready: true },
    { camReady: true, status: "ready", ready: true },
    { camReady: false, status: "ready", ready: false },
    { camReady: true, status: "manual_quote_required", ready: false },
  ])("CAM $camReady and quote $status gives ready=$ready", ({ camReady, status, ready }) => {
    expect(isCircuithubPriceReady(camReady, status)).toBe(ready);
  });
});

describe("CircuitHub workspace selection", () => {
  it("retains an available saved workspace and discards slugs unavailable to the current account", () => {
    const choices = [{ slug: "alpha" }, { slug: "beta" }];
    expect(chooseCircuithubWorkspace(choices, "beta")).toBe("beta");
    expect(chooseCircuithubWorkspace(choices, "another-account")).toBe("");
    expect(chooseCircuithubWorkspace([{ slug: "only-team" }], "")).toBe("only-team");
    expect(chooseCircuithubWorkspace([], "beta")).toBe("");
  });
});

describe("CircuitHub recovery checkpoints", () => {
  const checkpoint = {
    projectId: 12,
    revisionId: 24,
    camReady: true,
    unresolvedParts: [],
    quotes: [],
  };
  it("retains unrequested pending quantities when retrying a subset", () => {
    expect(
      mergeCircuithubResults({
        previous: {
          ...checkpoint,
          importAssumptions: ["Imported BOM columns"],
          requestedQuantities: [1, 5, 10],
          pendingQuantities: [5, 10],
        },
        incoming: checkpoint,
        requestedQuantities: [5],
        pendingQuantities: [],
      }),
    ).toMatchObject({
      importAssumptions: ["Imported BOM columns"],
      requestedQuantities: [1, 5, 10],
      pendingQuantities: [10],
    });
  });
  it("does not carry recovery metadata into another revision", () => {
    expect(
      mergeCircuithubResults({
        previous: {
          ...checkpoint,
          importAssumptions: ["Imported BOM columns"],
          requestedQuantities: [1, 5, 10],
          pendingQuantities: [5, 10],
        },
        incoming: { ...checkpoint, revisionId: 25 },
        requestedQuantities: [2],
        pendingQuantities: [2],
      }),
    ).toMatchObject({
      importAssumptions: undefined,
      requestedQuantities: [2],
      pendingQuantities: [2],
    });
  });
});
