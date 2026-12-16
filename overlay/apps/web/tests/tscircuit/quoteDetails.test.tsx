import { GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { initializeI18n } from "../../src/i18n/initializeI18n";
import { effectiveQuoteState } from "../../src/tscircuit/circuithubQuote";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import type { CircuithubQuoteResult } from "@t3tools/contracts";
import {
  CircuithubQuoteDetails,
  quoteOrigin,
  quoteShipDates,
} from "../../src/tscircuit/CircuithubQuoteDetails";

initializeI18n();
function renderToStaticMarkup(node: ReactNode) {
  return renderMarkup(
    <GTProvider locale="en" translations={{}}>
      {node}
    </GTProvider>,
  );
}

type Quote = CircuithubQuoteResult["quotes"][number];
const offer: Quote["offers"][number] = {
  id: 7,
  service: "priority",
  total: "125.50",
  unitPrice: "25.10",
  ships: null,
  checkoutUrl: null,
};
const quote: Quote = {
  id: 42,
  quantity: 5,
  currency: "USD",
  status: "ready",
  orderable: true,
  blockers: [],
  offers: [offer],
};

it("distinguishes same-service offers by country, assembly line, ID and full ship range", () => {
  const html = renderToStaticMarkup(
    <CircuithubQuoteDetails
      quote={{
        ...quote,
        offers: [
          {
            ...offer,
            fabricationCountry: "US",
            assemblyLine: "us_grid",
            shipDate: { earliest: "2026-12-08", latest: "2026-12-10" },
          },
          { ...offer, id: 8, fabricationCountry: "CN", assemblyLine: "conventional" },
        ],
      }}
    />,
  );
  for (const text of [
    "United States",
    "China",
    "us_grid",
    "conventional",
    "Offer #",
    "2026-12-08 – 2026-12-10",
  ])
    expect(html).toContain(text);
});
it("preserves unknown costs and discounts instead of inventing zero values", () => {
  const html = renderToStaticMarkup(<CircuithubQuoteDetails quote={quote} />);
  expect(html).toContain("Not recorded");
  expect(html).toContain("$125.50");
  expect(html).not.toContain("$0.00");
  expect(quoteOrigin(null)).toBe("Origin not guaranteed");
  expect(quoteOrigin(undefined)).toBe("Origin not provided");
});
it("keeps zero-priced lines, shows unknown vendor labels, and does not subtract discounts from the returned total again", () => {
  const html = renderToStaticMarkup(
    <CircuithubQuoteDetails
      quote={{
        ...quote,
        offers: [
          {
            ...offer,
            breakdown: {
              lineItems: [
                { type: "parts", label: "Parts supplied by you", amount: "0.00" },
                { type: "future", label: "Special process", amount: "145.50" },
              ],
              manufacturingSubtotal: "145.50",
              discounts: [{ type: "account", code: null, label: "Your pricing", amount: "20.00" }],
              excludes: ["shipping", "tax"],
            },
          },
        ],
      }}
    />,
  );
  for (const text of [
    "Parts supplied by you",
    "$0.00",
    "Special process",
    "−$20.00",
    "$125.50",
    "shipping, tax",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("$105.50");
});
it("renders quote state and reasons while blocking unsafe history documentation links", () => {
  const html = renderToStaticMarkup(
    <CircuithubQuoteDetails
      quote={{
        ...quote,
        state: "superseded",
        superseded: { reason: "design_changed", replacedBy: 43 },
        designFeedback: [
          {
            type: "future",
            summary: "Vendor guidance",
            reasons: ["Change your board"],
            potential: null,
            docsUrl: "javascript:alert(1)",
          },
        ],
        blockerDetails: [{ code: "no_supplier", bomLineIds: [123] }],
      }}
    />,
  );
  expect(html).toContain("design_changed");
  expect(html).toContain("BOM lines: 123");
  expect(html).toContain("Vendor guidance");
  expect(html).not.toContain("javascript:");
});
it("shows a single dispatch date once and preserves legacy dates", () => {
  expect(
    quoteShipDates({ ...offer, shipDate: { earliest: "2026-12-08", latest: "2026-12-08" } }),
  ).toBe("2026-12-08");
  expect(quoteShipDates({ ...offer, ships: "Dec 8" })).toBe("Dec 8");
});

it("marks saved snapshots expired at the vendor deadline while retaining superseded/ordered precedence", () => {
  const now = Date.parse("2026-11-29T14:00:00Z");
  expect(effectiveQuoteState({ state: "current", expiresAt: "2026-11-29T13:00:00Z" }, now)).toBe(
    "expired",
  );
  expect(effectiveQuoteState({ state: "ordered", expiresAt: "2026-11-29T13:00:00Z" }, now)).toBe(
    "ordered",
  );
  expect(effectiveQuoteState({ state: "superseded", expiresAt: "2026-11-29T13:00:00Z" }, now)).toBe(
    "superseded",
  );
  expect(effectiveQuoteState({ state: "current", expiresAt: "2026-11-30T13:00:00Z" }, now)).toBe(
    "current",
  );
});
