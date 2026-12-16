import { m } from "~/i18n/messages";
import { msg } from "gt-react";
import { useEffect, useState } from "react";
import type { OrderRequest, OrderResponsePayload } from "./orderRequest";

export type EstimateOutcome<T> =
  | { readonly status: "ready"; readonly estimate: T }
  | { readonly status: "failed"; readonly message: string };

export function useOrderEstimate<T>(input: {
  readonly enabled: boolean;
  readonly file: string;
  readonly run: number;
  readonly kind: "jlcpcb_quote" | "circuithub_estimate";
  readonly projectName: string;
  readonly circuitJsonText: string | null;
  readonly request: (request: OrderRequest, timeoutMs: number) => Promise<OrderResponsePayload>;
  readonly read: (payload: OrderResponsePayload) => T | null;
}) {
  const { enabled, file, run, kind, projectName, circuitJsonText, request, read } = input;
  const [quoted, setQuoted] = useState<{
    file: string;
    run: number;
    circuitJsonText: string | null;
    outcome: EstimateOutcome<T>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request an estimate for the current completed circuit from the isolated viewer
  useEffect(() => {
    if (!enabled) return;
    let superseded = false;
    const settle = (outcome: EstimateOutcome<T>) => {
      if (!superseded) setQuoted({ file, run, circuitJsonText, outcome });
    };
    void request({ kind, projectName, circuitJsonText }, 300_000).then(
      (payload) => {
        const estimate = read(payload);
        settle(
          estimate === null
            ? {
                status: "failed",
                message: m(msg("The estimate came back in a form this app cannot read.")),
              }
            : { status: "ready", estimate },
        );
      },
      (cause: unknown) =>
        settle({
          status: "failed",
          message:
            cause instanceof Error ? cause.message : m(msg("The estimate could not be made.")),
        }),
    );
    return () => {
      superseded = true;
    };
  }, [enabled, file, run, kind, projectName, circuitJsonText, request, read]);
  return quoted?.file === file && quoted.run === run && quoted.circuitJsonText === circuitJsonText
    ? quoted.outcome
    : null;
}
