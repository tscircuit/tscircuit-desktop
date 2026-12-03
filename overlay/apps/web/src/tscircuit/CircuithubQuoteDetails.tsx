import { m, type MessageResolver } from "~/i18n/messages";
import { msg, T, useMessages } from "gt-react";
import { Fragment } from "react";
import type { CircuithubQuoteResult } from "@t3tools/contracts";
import { quotePrice, safeCircuithubLink, effectiveQuoteState } from "./circuithubQuote";

type Quote = CircuithubQuoteResult["quotes"][number];
type Offer = Quote["offers"][number];

export function quoteShipDates(offer: Offer, resolve: MessageResolver = m): string {
  const earliest = offer.shipDate?.earliest;
  const latest = offer.shipDate?.latest;
  if (earliest && latest && earliest !== latest) return `${earliest} – ${latest}`;
  return earliest ?? latest ?? offer.ships ?? resolve(msg("Not available"));
}

export function quoteOrigin(
  country: string | null | undefined,
  resolve: MessageResolver = m,
): string {
  if (country === undefined) return resolve(msg("Origin not provided"));
  if (country === null) return resolve(msg("Origin not guaranteed"));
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
  const resolveMessage = useMessages();
  const state = effectiveQuoteState(quote, now);
  const price = (amount: string) => quotePrice(amount, quote.currency);
  return (
    <details className="border-t px-5 py-4 text-xs">
      <summary className="cursor-pointer font-medium">
        {quote.quantity}
        <T> boards · Quote #</T>
        {quote.id} · {state ?? resolveMessage(msg("State unavailable"))}
        <T> · View details</T>
      </summary>
      <div className="mt-4 space-y-5">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
          <dt>
            <T>Quote status</T>
          </dt>
          <dd>{quote.status || resolveMessage(msg("Unknown"))}</dd>
          <dt>
            <T>Manufacturing type</T>
          </dt>
          <dd>{quote.type ?? resolveMessage(msg("Not available"))}</dd>
          <dt>
            <T>Revision number</T>
          </dt>
          <dd>{quote.revisionNumber ?? resolveMessage(msg("Not available"))}</dd>
          <dt>
            <T>Created</T>
          </dt>
          <dd>{quote.createdAt ?? resolveMessage(msg("Not available"))}</dd>
          <dt>
            <T>Expires</T>
          </dt>
          <dd>{quote.expiresAt ?? resolveMessage(msg("Not available"))}</dd>
          <dt>
            <T>Price locked</T>
          </dt>
          <dd>
            {quote.locked == null
              ? resolveMessage(msg("Not available"))
              : quote.locked
                ? resolveMessage(msg("Yes"))
                : resolveMessage(msg("No"))}
          </dd>
          <dt>
            <T>Orderable</T>
          </dt>
          <dd>
            {quote.orderable && (state == null || state === "current")
              ? resolveMessage(msg("Yes"))
              : resolveMessage(msg("No"))}
          </dd>
          <dt>
            <T>Currency</T>
          </dt>
          <dd>{quote.currency}</dd>
          {quote.superseded ? (
            <>
              <dt>
                <T>Replaced because</T>
              </dt>
              <dd>{quote.superseded.reason}</dd>
              <dt>
                <T>Replacement quote</T>
              </dt>
              <dd>{quote.superseded.replacedBy ?? resolveMessage(msg("None requested"))}</dd>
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
              {offer.service}
              <T> · Offer #</T>
              {offer.id}
            </h4>
            <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[1fr_auto]">
              <dt>
                <T>PCB fabrication country</T>
              </dt>
              <dd>{quoteOrigin(offer.fabricationCountry, resolveMessage)}</dd>
              <dt>
                <T>Assembly line</T>
              </dt>
              <dd>{offer.assemblyLine ?? resolveMessage(msg("Not provided"))}</dd>
              <dt>
                <T>Dispatch from CircuitHub</T>
              </dt>
              <dd>{quoteShipDates(offer, resolveMessage)}</dd>
              {offer.breakdown?.lineItems == null ? (
                <>
                  <dt>
                    <T>Cost breakdown</T>
                  </dt>
                  <dd>
                    <T>Not recorded</T>
                  </dd>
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
                  <dt>
                    <T>Manufacturing subtotal</T>
                  </dt>
                  <dd>{price(offer.breakdown.manufacturingSubtotal)}</dd>
                </>
              ) : null}
              {offer.breakdown?.discounts == null ? (
                <>
                  <dt>
                    <T>Discounts</T>
                  </dt>
                  <dd>
                    <T>Not recorded</T>
                  </dd>
                </>
              ) : offer.breakdown.discounts.length === 0 ? (
                <>
                  <dt>
                    <T>Discounts</T>
                  </dt>
                  <dd>
                    <T>None applied</T>
                  </dd>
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
              <dt className="border-t pt-2 font-semibold">
                <T>Manufacturing total</T>
              </dt>
              <dd className="border-t pt-2 font-semibold">{price(offer.total)}</dd>
              <dt>
                <T>Per board (rounded)</T>
              </dt>
              <dd>
                {offer.unitPrice == null
                  ? resolveMessage(msg("Not available"))
                  : price(offer.unitPrice)}
              </dd>
              <dt>
                <T>Excludes</T>
              </dt>
              <dd>
                {(offer.breakdown?.excludes ?? ["shipping", "tax"]).join(", ") ||
                  resolveMessage(msg("Not specified"))}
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
              <T>Promotion · </T>
              {promotion.type} · {promotion.status}
            </h4>
            <p>{promotion.summary}</p>
            <p>
              <T>Quantity: </T>
              {promotion.quantity}
              {promotion.offerId
                ? resolveMessage(msg` · Offer #${{ value0: String(promotion.offerId) }}`)
                : ""}
              {promotion.designFeedbackId
                ? resolveMessage(
                    msg` · Feedback: ${{ value0: String(promotion.designFeedbackId) }}`,
                  )
                : ""}
            </p>
            {promotion.estimate ? (
              <>
                <p>
                  <T>Estimate for </T>
                  {promotion.estimate.quantity} boards: {price(promotion.estimate.totalPrice)} ·{" "}
                  {price(promotion.estimate.unitPrice)}
                  <T> per board</T>
                </p>
                <p>
                  <T>Priority comparison:</T>{" "}
                  {promotion.estimate.priorityTotalPrice == null
                    ? resolveMessage(msg("Not priced"))
                    : price(promotion.estimate.priorityTotalPrice)}{" "}
                  <T>· Potential savings:</T>{" "}
                  {promotion.estimate.savings == null
                    ? resolveMessage(msg("Not priced"))
                    : price(promotion.estimate.savings)}
                </p>
                <p className="text-muted-foreground">
                  <T>Estimate only; this is not an orderable offer.</T>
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
              <T>Design feedback · </T>
              {feedback.type}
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
                  <T>Potential for </T>
                  {feedback.potential.quantity}
                  <T> boards after changes:</T> {price(feedback.potential.totalPrice)}
                  <T> · Ships </T>
                  {feedback.potential.shipDate} · {feedback.potential.leadTimeBusinessDays}
                  <T> business days</T>
                </p>
                <p>
                  <T>Potential savings:</T>{" "}
                  {feedback.potential.savings == null
                    ? resolveMessage(msg("Not priced"))
                    : price(feedback.potential.savings)}
                  <T>. Create a new quote after making changes.</T>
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
                <T>CircuitHub design guidance</T>
              </a>
            ) : null}
          </section>
        ))}
        {(quote.blockerDetails ?? []).map((blocker) => (
          <p key={`${blocker.code}:${blocker.bomLineIds.join(",")}`}>
            <T>Cannot order: </T>
            {blocker.code}
            {blocker.bomLineIds.length
              ? resolveMessage(
                  msg` · BOM lines: ${{ value0: String(blocker.bomLineIds.join(", ")) }}`,
                )
              : ""}
          </p>
        ))}
      </div>
    </details>
  );
}
