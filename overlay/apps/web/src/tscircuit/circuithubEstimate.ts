import { isRecord, type OrderResponsePayload } from "./orderRequest";

type Service = "priority_express" | "priority" | "standard" | "flexible" | "grid_proto";
export interface CircuithubEstimateOffer {
  readonly fab: "us" | "overseas";
  readonly service: Service;
  readonly leadTimeDays: readonly [number, number];
  readonly boards: number;
  readonly parts: number;
  readonly assembly: number;
  readonly total: number;
  readonly perBoard: number;
}

export interface CircuithubEstimate {
  readonly quantity: number;
  readonly offers: readonly CircuithubEstimateOffer[];
  readonly notes: readonly string[];
  readonly gridProtoReasons: readonly string[];
  readonly calibratedOn: string | null;
}

const amount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.slice(0, 32).flatMap((item) => (typeof item === "string" ? [item.slice(0, 500)] : []))
    : [];

function readOffer(value: unknown): CircuithubEstimateOffer | null {
  if (
    !isRecord(value) ||
    (value.fab !== "us" && value.fab !== "overseas") ||
    (value.service !== "priority_express" &&
      value.service !== "priority" &&
      value.service !== "standard" &&
      value.service !== "flexible")
  )
    return null;
  const days = value.leadTimeDays;
  if (
    !Array.isArray(days) ||
    days.length !== 2 ||
    !amount(days[0]) ||
    !amount(days[1]) ||
    days[1] < days[0] ||
    !amount(value.boards) ||
    !amount(value.parts) ||
    !amount(value.assembly) ||
    !amount(value.total) ||
    !amount(value.perBoard)
  )
    return null;
  return {
    fab: value.fab,
    service: value.service,
    leadTimeDays: [days[0], days[1]],
    boards: value.boards,
    parts: value.parts,
    assembly: value.assembly,
    total: value.total,
    perBoard: value.perBoard,
  };
}

export function readCircuithubEstimate(payload: OrderResponsePayload): CircuithubEstimate | null {
  const estimate = payload.estimate;
  if (
    !isRecord(estimate) ||
    !amount(estimate.quantity) ||
    !Number.isInteger(estimate.quantity) ||
    estimate.quantity < 1 ||
    !Array.isArray(estimate.offers) ||
    estimate.offers.length === 0 ||
    estimate.offers.length > 7 ||
    !isRecord(estimate.gridProto)
  )
    return null;
  const offers = estimate.offers.map(readOffer);
  if (!offers.every((offer) => offer !== null)) return null;
  const grid = estimate.gridProto;
  if (grid.eligible === true) {
    const express = offers.find(
      (offer) => offer.fab === "us" && offer.service === "priority_express",
    );
    if (
      !express ||
      !amount(grid.boards) ||
      !amount(grid.parts) ||
      !amount(grid.assembly) ||
      !amount(grid.total) ||
      !amount(grid.perBoard)
    )
      return null;
    offers.push({
      fab: "us",
      service: "grid_proto",
      leadTimeDays: express.leadTimeDays,
      boards: grid.boards,
      parts: grid.parts,
      assembly: grid.assembly,
      total: grid.total,
      perBoard: grid.perBoard,
    });
  } else if (grid.eligible !== false) return null;
  return {
    quantity: estimate.quantity,
    offers,
    notes: strings(estimate.notes),
    gridProtoReasons: grid.eligible ? [] : strings(grid.reasons),
    calibratedOn:
      typeof payload.calibrated_on === "string" ? payload.calibrated_on.slice(0, 40) : null,
  };
}

export const estimateServiceName = (service: Service): string =>
  ({
    priority_express: "Priority Express",
    priority: "Priority",
    standard: "Standard",
    flexible: "Flexible",
    grid_proto: "Grid Proto",
  })[service];

export const lowestRegularCircuithubOffer = (estimate: CircuithubEstimate) =>
  lowestCircuithubOffersByOrigin(estimate).toSorted(compareOffer)[0]!;

const compareOffer = (a: CircuithubEstimateOffer, b: CircuithubEstimateOffer) =>
  a.total - b.total ||
  a.leadTimeDays[1] - b.leadTimeDays[1] ||
  a.leadTimeDays[0] - b.leadTimeDays[0];

export function lowestCircuithubOffersByOrigin(estimate: CircuithubEstimate) {
  return (["us", "overseas"] as const).flatMap((fab) => {
    const lowest = estimate.offers
      .filter((offer) => offer.fab === fab && offer.service !== "grid_proto")
      .toSorted(compareOffer)[0];
    return lowest ? [lowest] : [];
  });
}

export const estimateOrigin = (fab: CircuithubEstimateOffer["fab"]) =>
  fab === "us" ? "United States" : "Overseas";
