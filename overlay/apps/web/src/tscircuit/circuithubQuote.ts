import type { CircuithubQuoteResult } from "@t3tools/contracts";
export function parseCircuithubQuantities(text: string): readonly number[] {
  const values = text.split(",").map((value) => value.trim());
  if (
    values.length < 1 ||
    values.length > 12 ||
    values.some((value) => !/^[1-9]\d*$/.test(value) || Number(value) > 100_000)
  ) {
    throw new Error("Enter up to 12 quantities between 1 and 100000, separated by commas.");
  }
  return [...new Set(values.map(Number))];
}

export function quotePrice(amount: string, currency: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
  } catch {
    return `${amount} ${currency}`;
  }
}

/** Keep unknown pricing states provisional until the API explicitly reports completion. */
export function isCircuithubPriceReady(camReady: boolean, status: string): boolean {
  return camReady && (status === "ready" || status === "complete");
}

/** Never reuse a saved slug that is not available to the current account. */
export function chooseCircuithubWorkspace(
  workspaces: readonly { readonly slug: string }[],
  previous: string,
): string {
  if (workspaces.some((workspace) => workspace.slug === previous)) return previous;
  return workspaces.length === 1 ? workspaces[0]!.slug : "";
}

/** Revalidate links at the display boundary, including links read from editable project history. */
export function safeCircuithubLink(value: string | null | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "circuithub.com" || url.hostname.endsWith(".circuithub.com"))
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function effectiveQuoteState(
  quote: {
    readonly state?: string | null | undefined;
    readonly expiresAt?: string | null | undefined;
  },
  now: number,
): string | null {
  if (quote.state != null && quote.state !== "current") return quote.state;
  const expires = quote.expiresAt == null ? NaN : Date.parse(quote.expiresAt);
  return Number.isFinite(expires) && expires <= now ? "expired" : (quote.state ?? null);
}

export function mergeCircuithubResults(options: {
  previous: CircuithubQuoteResult | null;
  incoming: CircuithubQuoteResult;
  requestedQuantities: readonly number[];
  pendingQuantities: readonly number[];
}): CircuithubQuoteResult {
  const { previous, incoming, requestedQuantities, pendingQuantities } = options;
  const sameRevision =
    previous?.projectId === incoming.projectId && previous?.revisionId === incoming.revisionId;
  const quotes = new Map(
    (sameRevision ? previous.quotes : []).map((quote) => [quote.quantity, quote]),
  );
  for (const quote of incoming.quotes) quotes.set(quote.quantity, quote);
  return {
    ...incoming,
    quotes: [...quotes.values()],
    requestedQuantities: [
      ...new Set([
        ...(sameRevision
          ? (previous.requestedQuantities ?? previous.quotes.map((quote) => quote.quantity))
          : []),
        ...requestedQuantities,
      ]),
    ],
    pendingQuantities: [
      ...new Set([
        ...(sameRevision
          ? (previous.pendingQuantities ?? []).filter(
              (quantity) => !requestedQuantities.includes(quantity),
            )
          : []),
        ...pendingQuantities,
      ]),
    ],
  };
}
