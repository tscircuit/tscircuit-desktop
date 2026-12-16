import { T, msg, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import {
  estimateOrigin,
  estimateServiceName,
  lowestRegularCircuithubOffer,
  lowestCircuithubOffersByOrigin,
  type CircuithubEstimate,
  type CircuithubEstimateOffer,
} from "./circuithubEstimate";
import { formatUsd } from "./jlcpcbEstimate";
import type { EstimateOutcome } from "./useOrderEstimate";

type Outcome = EstimateOutcome<CircuithubEstimate> | null;
const leadTime = (offer: CircuithubEstimateOffer) =>
  `${offer.leadTimeDays[0]}–${offer.leadTimeDays[1]} days`;

export function CircuithubEstimatePrice({ outcome }: { readonly outcome: Outcome }) {
  if (outcome === null)
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs" role="status">
        <Spinner className="size-3" /> <T>Estimating</T>
      </span>
    );
  if (outcome.status === "failed")
    return (
      <span className="text-muted-foreground text-xs">
        <T>no estimate</T>
      </span>
    );
  return (
    <span className="text-sm tabular-nums">
      ~{formatUsd(lowestRegularCircuithubOffer(outcome.estimate).total)}
    </span>
  );
}

export function CircuithubGridProtoSummary({ outcome }: { readonly outcome: Outcome }) {
  const resolveMessage = useMessages();
  if (outcome?.status !== "ready") return null;
  const grid = outcome.estimate.offers.find((offer) => offer.service === "grid_proto");
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 pb-3 text-xs">
      <span className="text-muted-foreground">
        <T>Grid Proto ·</T>{" "}
        {grid ? resolveMessage(msg("Eligible")) : resolveMessage(msg("Not eligible"))}
      </span>
      {grid ? (
        <span className="tabular-nums">
          ~{formatUsd(grid.total)} · {leadTime(grid)}
        </span>
      ) : null}
    </div>
  );
}

function EstimateStatus({ outcome }: { readonly outcome: Outcome }) {
  return outcome?.status === "failed" ? (
    <p role="alert">
      <T>CircuitHub's price could not be estimated:</T> {outcome.message}
    </p>
  ) : (
    <p className="flex items-center gap-2 text-muted-foreground" role="status">
      <Spinner className="size-3" /> <T>Estimating CircuitHub prices</T>
    </p>
  );
}

export function CircuithubEstimateSummary({
  outcome,
  onViewDetails,
}: {
  readonly outcome: Outcome;
  readonly onViewDetails: () => void;
}) {
  const resolveMessage = useMessages();
  if (outcome === null || outcome.status === "failed") return <EstimateStatus outcome={outcome} />;
  return (
    <div className="space-y-2">
      <table
        className="w-full text-left"
        aria-label={resolveMessage(msg("Lowest CircuitHub estimates by fabrication origin"))}
      >
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="pb-2 font-normal">
              <T>Country / region</T>
            </th>
            <th scope="col" className="pb-2 font-normal">
              <T>Lead time</T>
            </th>
            <th scope="col" className="pb-2 text-right font-normal">
              <T>Total</T>
            </th>
          </tr>
        </thead>
        <tbody>
          {lowestCircuithubOffersByOrigin(outcome.estimate).map((offer) => (
            <tr key={offer.fab}>
              <th scope="row" className="py-1.5 font-medium">
                {estimateOrigin(offer.fab)}
              </th>
              <td className="py-1.5 text-muted-foreground tabular-nums">{leadTime(offer)}</td>
              <td className="py-1.5 text-right tabular-nums">~{formatUsd(offer.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex justify-end border-t pt-2">
        <Button
          size="xs"
          variant="ghost"
          aria-label={resolveMessage(msg("View CircuitHub estimate details"))}
          onClick={onViewDetails}
        >
          <T>View details</T>
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </Button>
      </div>
    </div>
  );
}

function CostBreakdown({ offer }: { readonly offer: CircuithubEstimateOffer }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 pt-2 text-xs">
      <dt>
        <T>Boards</T>
      </dt>
      <dd className="text-right tabular-nums">{formatUsd(offer.boards)}</dd>
      <dt>
        <T>Parts</T>
      </dt>
      <dd className="text-right tabular-nums">{formatUsd(offer.parts)}</dd>
      <dt>
        <T>Assembly</T>
      </dt>
      <dd className="text-right tabular-nums">{formatUsd(offer.assembly)}</dd>
    </dl>
  );
}

export function CircuithubEstimateDetails({
  outcome,
  onGetQuote,
}: {
  readonly outcome: Outcome;
  readonly onGetQuote: () => void;
}) {
  const resolveMessage = useMessages();
  if (outcome === null || outcome.status === "failed")
    return (
      <section className="space-y-4 rounded-xl border p-4">
        <EstimateStatus outcome={outcome} />
        <Button size="sm" variant="outline" onClick={onGetQuote}>
          <T>Get live quote</T>
        </Button>
      </section>
    );
  const { estimate } = outcome;
  const lowest = lowestRegularCircuithubOffer(estimate);
  const grid = estimate.offers.find((offer) => offer.service === "grid_proto");
  return (
    <section
      className="min-w-0 overflow-hidden rounded-xl border"
      aria-label={resolveMessage(msg("CircuitHub estimate details"))}
    >
      <header className="flex flex-wrap items-center justify-between gap-4 border-b p-4">
        <div>
          <p className="text-2xl font-semibold tabular-nums">~{formatUsd(lowest.total)}</p>
          <p className="mt-1 text-sm">
            {estimate.quantity} <T>assembled boards ·</T> {estimateOrigin(lowest.fab)} ·{" "}
            {leadTime(lowest)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>USD · Shipping and tax excluded</T>
          </p>
        </div>
        <Button size="sm" onClick={onGetQuote}>
          <T>Get live quote</T>
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </Button>
      </header>
      <Table>
        <caption className="sr-only">
          <T>CircuitHub manufacturing estimates for</T> {estimate.quantity} <T>assembled boards</T>
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead>
              <T>Fabrication / service</T>
            </TableHead>
            <TableHead>
              <T>Lead time</T>
            </TableHead>
            <TableHead className="text-right">
              <T>Each</T>
            </TableHead>
            <TableHead className="text-right">
              <T>Total</T>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {estimate.offers
            .filter((offer) => offer.service !== "grid_proto")
            .map((offer) => (
              <TableRow key={`${offer.fab}:${offer.service}`}>
                <TableCell>
                  <span className="font-medium">{estimateOrigin(offer.fab)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {estimateServiceName(offer.service)}
                  </span>
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      <T>Cost breakdown</T>
                    </summary>
                    <CostBreakdown offer={offer} />
                  </details>
                </TableCell>
                <TableCell>{leadTime(offer)}</TableCell>
                <TableCell className="text-right">
                  <span className="tabular-nums">{formatUsd(offer.perBoard)}</span>
                </TableCell>
                <TableCell className="text-right">
                  <span className="tabular-nums">{formatUsd(offer.total)}</span>
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
      <details className="border-t p-4 text-xs">
        <summary className="cursor-pointer font-medium">
          <T>Grid Proto eligibility</T>
        </summary>
        <div className="mt-3 space-y-2">
          {grid ? (
            <>
              <p>
                <T>Fabrication:</T> {estimateOrigin(grid.fab)}
              </p>
              <p>
                <T>Optional Grid Proto estimate:</T> {formatUsd(grid.total)} <T>total ·</T>{" "}
                {formatUsd(grid.perBoard)} <T>each ·</T> {leadTime(grid)}
              </p>
              <CostBreakdown offer={grid} />
            </>
          ) : (
            <p>
              <T>Not eligible</T>
              {estimate.gridProtoReasons.length ? `: ${estimate.gridProtoReasons.join("; ")}` : ""}.
            </p>
          )}
        </div>
      </details>
      <details className="border-t p-4 text-xs">
        <summary className="cursor-pointer font-medium">
          <T>Estimate information</T>
        </summary>
        <div className="mt-3 space-y-2 text-muted-foreground">
          <p>
            <T>Offline estimate for</T> {estimate.quantity}{" "}
            <T>
              assembled boards. All offers use US assembly. Overseas fabrication does not specify a
              country.
            </T>
          </p>
          <p>
            <T>
              Prices exclude shipping and tax. Regular manufacturing prices are shown by default,
              without Grid Proto discounts. A live quote confirms parts, availability and pricing.
            </T>
          </p>
          {estimate.calibratedOn ? (
            <p>
              <T>Calibrated on</T> {estimate.calibratedOn}.
            </p>
          ) : null}
          {estimate.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      </details>
    </section>
  );
}
