import { expect, it } from "vite-plus/test";
import {
  lowestCircuithubOffer,
  readCircuithubEstimate,
} from "../../src/tscircuit/circuithubEstimate";

const payload = () => ({
  calibrated_on: "2026-12-01",
  estimate: {
    quantity: 5,
    notes: [],
    offers: [
      {
        fab: "us",
        service: "priority_express",
        leadTimeDays: [2, 4],
        boards: 100,
        parts: 10,
        assembly: 90,
        total: 200,
        perBoard: 40,
      },
      {
        fab: "overseas",
        service: "flexible",
        leadTimeDays: [15, 25],
        boards: 40,
        parts: 10,
        assembly: 50,
        total: 100,
        perBoard: 20,
      },
    ],
    gridProto: {
      eligible: true,
      reasons: [],
      boards: 50,
      parts: 10,
      assembly: 45,
      total: 105,
      perBoard: 21,
    },
  },
});

it("reads all service breakdowns, eligibility and the lowest complete batch total", () => {
  const estimate = readCircuithubEstimate(payload())!;
  expect(estimate.quantity).toBe(5);
  expect(estimate.calibratedOn).toBe("2026-12-01");
  expect(estimate.offers).toHaveLength(3);
  expect(estimate.offers.at(-1)).toMatchObject({
    service: "grid_proto",
    total: 105,
    leadTimeDays: [2, 4],
  });
  expect(lowestCircuithubOffer(estimate)).toMatchObject({
    fab: "overseas",
    service: "flexible",
    total: 100,
  });
  const notEligible = readCircuithubEstimate({
    estimate: {
      ...payload().estimate,
      gridProto: { eligible: false, reasons: ["through-hole parts: J1"] },
    },
  })!;
  expect(notEligible.offers).toHaveLength(2);
  expect(notEligible.gridProtoReasons).toEqual(["through-hole parts: J1"]);
});

it("rejects malformed totals, quantities, lead times and partial eligible offers", () => {
  const { estimate } = payload();
  const offer = estimate.offers[0]!;
  for (const invalid of [
    null,
    { ...estimate, quantity: 0 },
    { ...estimate, quantity: 1.5 },
    { ...estimate, offers: [] },
    { ...estimate, offers: [{ ...offer, total: NaN }] },
    { ...estimate, offers: [{ ...offer, perBoard: -1 }] },
    { ...estimate, offers: [{ ...offer, leadTimeDays: [10, 2] }] },
    { ...estimate, offers: [{ ...offer, service: "unknown" }] },
    { ...estimate, gridProto: { eligible: true, total: 100 } },
  ])
    expect(readCircuithubEstimate({ estimate: invalid })).toBeNull();
});
