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
  estimateServiceName,
  lowestRegularCircuithubOffer,
  type CircuithubEstimate,
} from "./circuithubEstimate";
import { formatUsd } from "./jlcpcbEstimate";
import type { EstimateOutcome } from "./useOrderEstimate";

export function CircuithubEstimatePrice({
  outcome,
}: {
  readonly outcome: EstimateOutcome<CircuithubEstimate> | null;
}) {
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

export function CircuithubEstimateDetails({
  outcome,
  onGetQuote,
}: {
  readonly outcome: EstimateOutcome<CircuithubEstimate> | null;
  readonly onGetQuote: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">
        Offline estimate for {outcome?.status === "ready" ? outcome.estimate.quantity : 5} assembled
        boards. Shipping and tax are excluded. Get a live quote to confirm parts, availability and
        pricing.
      </p>
      {outcome === null ? (
        <p role="status">Estimating CircuitHub prices.</p>
      ) : outcome.status === "failed" ? (
        <p role="alert">CircuitHub's price could not be estimated: {outcome.message}</p>
      ) : (
        <>
          <Table>
            <caption className="sr-only">
              CircuitHub estimates for {outcome.estimate.quantity} assembled boards, in USD
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead>Service / fabrication</TableHead>
                <TableHead>Lead time</TableHead>
                <TableHead>Total</TableHead>
                <TableHead>Each</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {outcome.estimate.offers.map((offer) => (
                <TableRow key={`${offer.fab}:${offer.service}`}>
                  <TableCell>
                    <span className="font-medium">{estimateServiceName(offer.service)}</span>
                    <span className="block text-muted-foreground">
                      {offer.fab === "us" ? "US fabrication" : "Overseas fabrication"}
                    </span>
                    <details>
                      <summary>Cost breakdown</summary>
                      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 pt-2">
                        <dt>Boards</dt>
                        <dd>{formatUsd(offer.boards)}</dd>
                        <dt>Parts</dt>
                        <dd>{formatUsd(offer.parts)}</dd>
                        <dt>Assembly</dt>
                        <dd>{formatUsd(offer.assembly)}</dd>
                      </dl>
                    </details>
                  </TableCell>
                  <TableCell>
                    {offer.leadTimeDays[0]}–{offer.leadTimeDays[1]} days
                  </TableCell>
                  <TableCell>{formatUsd(offer.total)}</TableCell>
                  <TableCell>{formatUsd(offer.perBoard)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-muted-foreground">
            All offers use US assembly. The summary shows the lowest regular manufacturing total,
            excluding Grid Proto discounts.
            {outcome.estimate.calibratedOn
              ? ` Calibrated on ${outcome.estimate.calibratedOn}.`
              : ""}
          </p>
          {outcome.estimate.gridProtoReasons.length ? (
            <p>Grid Proto is unavailable: {outcome.estimate.gridProtoReasons.join("; ")}.</p>
          ) : null}
          {outcome.estimate.notes.map((note) => (
            <p key={note} className="text-muted-foreground">
              {note}
            </p>
          ))}
        </>
      )}
      <div>
        <Button size="sm" variant="outline" onClick={onGetQuote}>
          Get live CircuitHub quote
        </Button>
      </div>
    </div>
  );
}
