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
        <Spinner className="size-3" /> Estimating
      </span>
    );
  if (outcome.status === "failed")
    return <span className="text-muted-foreground text-xs">no estimate</span>;
  return (
    <span className="text-sm tabular-nums">
      ~{formatUsd(lowestRegularCircuithubOffer(outcome.estimate).total)}
    </span>
  );
}

export function CircuithubGridProtoSummary({ outcome }: { readonly outcome: Outcome }) {
  if (outcome?.status !== "ready") return null;
  const grid = outcome.estimate.offers.find((offer) => offer.service === "grid_proto");
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 pb-3 text-xs">
      <span className="text-muted-foreground">
        Grid Proto · {grid ? "Eligible" : "Not eligible"}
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
    <p role="alert">CircuitHub's price could not be estimated: {outcome.message}</p>
  ) : (
    <p className="flex items-center gap-2 text-muted-foreground" role="status">
      <Spinner className="size-3" /> Estimating CircuitHub prices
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
  if (outcome === null || outcome.status === "failed") return <EstimateStatus outcome={outcome} />;
  return (
    <div className="space-y-2">
      <table
        className="w-full text-left"
        aria-label="Lowest CircuitHub estimates by fabrication origin"
      >
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="pb-2 font-normal">
              Country / region
            </th>
            <th scope="col" className="pb-2 font-normal">
              Lead time
            </th>
            <th scope="col" className="pb-2 text-right font-normal">
              Total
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
          aria-label="View CircuitHub estimate details"
          onClick={onViewDetails}
        >
          View details
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </Button>
      </div>
    </div>
  );
}

function CostBreakdown({ offer }: { readonly offer: CircuithubEstimateOffer }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 pt-2 text-xs">
      <dt>Boards</dt>
      <dd className="text-right tabular-nums">{formatUsd(offer.boards)}</dd>
      <dt>Parts</dt>
      <dd className="text-right tabular-nums">{formatUsd(offer.parts)}</dd>
      <dt>Assembly</dt>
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
  if (outcome === null || outcome.status === "failed")
    return (
      <section className="space-y-4 rounded-xl border p-4">
        <EstimateStatus outcome={outcome} />
        <Button size="sm" variant="outline" onClick={onGetQuote}>
          Get live quote
        </Button>
      </section>
    );
  const { estimate } = outcome;
  const lowest = lowestRegularCircuithubOffer(estimate);
  const grid = estimate.offers.find((offer) => offer.service === "grid_proto");
  return (
    <section
      className="min-w-0 overflow-hidden rounded-xl border"
      aria-label="CircuitHub estimate details"
    >
      <header className="flex flex-wrap items-center justify-between gap-4 border-b p-4">
        <div>
          <p className="text-2xl font-semibold tabular-nums">~{formatUsd(lowest.total)}</p>
          <p className="mt-1 text-sm">
            {estimate.quantity} assembled boards · {estimateOrigin(lowest.fab)} · {leadTime(lowest)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">USD · Shipping and tax excluded</p>
        </div>
        <Button size="sm" onClick={onGetQuote}>
          Get live quote
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </Button>
      </header>
      <Table>
        <caption className="sr-only">
          CircuitHub manufacturing estimates for {estimate.quantity} assembled boards
        </caption>
        <TableHeader>
          <TableRow>
            <TableHead>Fabrication / service</TableHead>
            <TableHead>Lead time</TableHead>
            <TableHead className="text-right">Each</TableHead>
            <TableHead className="text-right">Total</TableHead>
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
                      Cost breakdown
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
        <summary className="cursor-pointer font-medium">Grid Proto eligibility</summary>
        <div className="mt-3 space-y-2">
          {grid ? (
            <>
              <p>Fabrication: {estimateOrigin(grid.fab)}</p>
              <p>
                Optional Grid Proto estimate: {formatUsd(grid.total)} total ·{" "}
                {formatUsd(grid.perBoard)} each · {leadTime(grid)}
              </p>
              <CostBreakdown offer={grid} />
            </>
          ) : (
            <p>
              Not eligible
              {estimate.gridProtoReasons.length ? `: ${estimate.gridProtoReasons.join("; ")}` : ""}.
            </p>
          )}
        </div>
      </details>
      <details className="border-t p-4 text-xs">
        <summary className="cursor-pointer font-medium">Estimate information</summary>
        <div className="mt-3 space-y-2 text-muted-foreground">
          <p>
            Offline estimate for {estimate.quantity} assembled boards. All offers use US assembly.
            Overseas fabrication does not specify a country.
          </p>
          <p>
            Prices exclude shipping and tax. Regular manufacturing prices are shown by default,
            without Grid Proto discounts. A live quote confirms parts, availability and pricing.
          </p>
          {estimate.calibratedOn ? <p>Calibrated on {estimate.calibratedOn}.</p> : null}
          {estimate.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      </details>
    </section>
  );
}
