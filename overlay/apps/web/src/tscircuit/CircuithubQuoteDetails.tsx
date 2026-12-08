import { Fragment } from "react";
import type { CircuithubQuoteResult } from "@t3tools/contracts";
import { quotePrice, safeCircuithubLink, effectiveQuoteState } from "./circuithubQuote";

type Quote = CircuithubQuoteResult["quotes"][number];
type Offer = Quote["offers"][number];

export function quoteShipDates(offer: Offer): string {
  const earliest = offer.shipDate?.earliest;
  const latest = offer.shipDate?.latest;
  if (earliest && latest && earliest !== latest) return `${earliest} – ${latest}`;
  return earliest ?? latest ?? offer.ships ?? "Not available";
}

export function quoteOrigin(country: string | null | undefined): string {
  if (country === undefined) return "Origin not provided";
  if (country === null) return "Origin not guaranteed";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(country) ?? country;
  } catch {
    return country;
  }
}

/** Display metadata without inferring missing costs or recalculating the vendor total. */
export function CircuithubQuoteDetails({
  quote,
  now = 0,
}: {
  readonly quote: Quote;
  readonly now?: number;
}) {
  const state = effectiveQuoteState(quote, now);
  const price = (amount: string) => quotePrice(amount, quote.currency);
  return (
    <details aria-label={`Quote ${quote.id} details`} className="border-t px-5 py-4 text-xs">
      <summary className="cursor-pointer font-medium">
        {quote.quantity} {quote.quantity === 1 ? "board" : "boards"} · Details
      </summary>
      <div className="mt-4 space-y-5">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
          <dt>Quote ID</dt>
          <dd>{quote.id}</dd>
          <dt>Quote state</dt>
          <dd>{state ?? "State unavailable"}</dd>
          <dt>Quote status</dt>
          <dd>{quote.status || "Unknown"}</dd>
          <dt>Manufacturing type</dt>
          <dd>{quote.type ?? "Not available"}</dd>
          <dt>Revision number</dt>
          <dd>{quote.revisionNumber ?? "Not available"}</dd>
          <dt>Created</dt>
          <dd>{quote.createdAt ?? "Not available"}</dd>
          <dt>Expires</dt>
          <dd>{quote.expiresAt ?? "Not available"}</dd>
          <dt>Price locked</dt>
          <dd>{quote.locked == null ? "Not available" : quote.locked ? "Yes" : "No"}</dd>
          <dt>Orderable</dt>
          <dd>{quote.orderable && (state == null || state === "current") ? "Yes" : "No"}</dd>
          <dt>Currency</dt>
          <dd>{quote.currency}</dd>
          {quote.superseded ? (
            <>
              <dt>Replaced because</dt>
              <dd>{quote.superseded.reason}</dd>
              <dt>Replacement quote</dt>
              <dd>{quote.superseded.replacedBy ?? "None requested"}</dd>
            </>
          ) : null}
        </dl>
        {quote.offers.map((offer) => (
          <section
            key={offer.id}
            aria-label={`${offer.service} offer ${offer.id}`}
            className="rounded-lg border p-4"
          >
            <h4 className="font-medium">
              {offer.service} · Offer #{offer.id}
            </h4>
            <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[1fr_auto]">
              <dt>PCB fabrication country</dt>
              <dd>{quoteOrigin(offer.fabricationCountry)}</dd>
              <dt>Assembly line</dt>
              <dd>{offer.assemblyLine ?? "Not provided"}</dd>
              <dt>Dispatch from CircuitHub</dt>
              <dd>{quoteShipDates(offer)}</dd>
              {offer.breakdown?.lineItems == null ? (
                <>
                  <dt>Cost breakdown</dt>
                  <dd>Not recorded</dd>
                </>
              ) : (
                offer.breakdown.lineItems.map((line) => (
                  <Fragment key={`${line.type}:${line.label}:${line.amount}`}>
                    <dt>{line.label}</dt>
                    <dd>{price(line.amount)}</dd>
                  </Fragment>
                ))
              )}
              {offer.breakdown?.manufacturingSubtotal != null ? (
                <>
                  <dt>Manufacturing subtotal</dt>
                  <dd>{price(offer.breakdown.manufacturingSubtotal)}</dd>
                </>
              ) : null}
              {offer.breakdown?.discounts == null ? (
                <>
                  <dt>Discounts</dt>
                  <dd>Not recorded</dd>
                </>
              ) : offer.breakdown.discounts.length === 0 ? (
                <>
                  <dt>Discounts</dt>
                  <dd>None applied</dd>
                </>
              ) : (
                offer.breakdown.discounts.map((discount) => (
                  <Fragment key={`${discount.type}:${discount.label}:${discount.amount}`}>
                    <dt>
                      {discount.label}
                      {discount.code ? ` (${discount.code})` : ""}
                    </dt>
                    <dd>−{price(discount.amount)}</dd>
                  </Fragment>
                ))
              )}
              <dt className="border-t pt-2 font-semibold">Manufacturing total</dt>
              <dd className="border-t pt-2 font-semibold">{price(offer.total)}</dd>
              <dt>Per board (rounded)</dt>
              <dd>{offer.unitPrice == null ? "Not available" : price(offer.unitPrice)}</dd>
              <dt>Excludes</dt>
              <dd>
                {(offer.breakdown?.excludes ?? ["shipping", "tax"]).join(", ") || "Not specified"}
              </dd>
            </dl>
          </section>
        ))}
        {(quote.promotions ?? []).map((promotion) => (
          <section
            key={`${promotion.type}:${promotion.quantity}:${promotion.status}:${promotion.offerId}`}
            className="space-y-2 rounded-lg border p-4"
          >
            <h4 className="font-medium">
              Promotion · {promotion.type} · {promotion.status}
            </h4>
            <p>{promotion.summary}</p>
            <p>
              Quantity: {promotion.quantity}
              {promotion.offerId ? ` · Offer #${promotion.offerId}` : ""}
              {promotion.designFeedbackId ? ` · Feedback: ${promotion.designFeedbackId}` : ""}
            </p>
            {promotion.estimate ? (
              <>
                <p>
                  Estimate for {promotion.estimate.quantity} boards:{" "}
                  {price(promotion.estimate.totalPrice)} · {price(promotion.estimate.unitPrice)} per
                  board
                </p>
                <p>
                  Priority comparison:{" "}
                  {promotion.estimate.priorityTotalPrice == null
                    ? "Not priced"
                    : price(promotion.estimate.priorityTotalPrice)}{" "}
                  · Potential savings:{" "}
                  {promotion.estimate.savings == null
                    ? "Not priced"
                    : price(promotion.estimate.savings)}
                </p>
                <p className="text-muted-foreground">
                  Estimate only; this is not an orderable offer.
                </p>
              </>
            ) : null}
          </section>
        ))}
        {(quote.designFeedback ?? []).map((feedback) => (
          <section
            key={feedback.id ?? `${feedback.type}:${feedback.summary}`}
            className="space-y-2 rounded-lg border p-4"
          >
            <h4 className="font-medium">
              Design feedback · {feedback.type}
              {feedback.id ? ` · ${feedback.id}` : ""}
            </h4>
            <p>{feedback.summary}</p>
            <ul className="list-disc space-y-1 pl-5">
              {feedback.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            {feedback.potential ? (
              <>
                <p>
                  Potential for {feedback.potential.quantity} boards after changes:{" "}
                  {price(feedback.potential.totalPrice)} · Ships {feedback.potential.shipDate} ·{" "}
                  {feedback.potential.leadTimeBusinessDays} business days
                </p>
                <p>
                  Potential savings:{" "}
                  {feedback.potential.savings == null
                    ? "Not priced"
                    : price(feedback.potential.savings)}
                  . Create a new quote after making changes.
                </p>
              </>
            ) : null}
            {safeCircuithubLink(feedback.docsUrl) ? (
              <a
                className="underline"
                href={safeCircuithubLink(feedback.docsUrl) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
              >
                CircuitHub design guidance
              </a>
            ) : null}
          </section>
        ))}
        {(quote.blockerDetails ?? []).map((blocker) => (
          <p key={`${blocker.code}:${blocker.bomLineIds.join(",")}`}>
            Cannot order: {blocker.code}
            {blocker.bomLineIds.length ? ` · BOM lines: ${blocker.bomLineIds.join(", ")}` : ""}
          </p>
        ))}
      </div>
    </details>
  );
}
