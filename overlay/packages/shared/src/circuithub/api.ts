import type { CircuithubQuoteMetadata, CircuithubPriceBreakdown } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
/** CircuitHub v1 operations shared with tscircuit/cli's CircuitHub integration (MIT). */
export interface Upload {
  filename: string;
  objectKey: string;
  uploadUrl: string;
  headers?: readonly (readonly [string, string])[];
}
export interface Quote extends CircuithubQuoteMetadata {
  id: number;
  quantity: number;
  currency?: string;
  status: string;
  orderable?: boolean;
  offers: {
    id: number;
    service: string;
    checkoutUrl?: string;
    price: Partial<CircuithubPriceBreakdown> & {
      subtotal?: string | null;
      lineItemsTotal?: string | null;
      unitPrice?: string | null;
      manufacturingTotal?: string | null;
      manufacturingUnitPrice?: string | null;
    };
    fabricationCountry?: string | null;
    assemblyLine?: string | null;
    shipDate?: { earliest?: string; latest?: string };
  }[];
  blockers?: { code: string; bomLineIds?: number[] }[];
  manualQuoteReasons?: { code: string; message: string }[];
}
export interface Board {
  hasCamReport?: boolean;
  spec?: { minPitchMM?: number | null; minHoleSizeMM?: number | null };
}
export interface Bom {
  bomLines: { status: string; placements?: { ref: string }[]; referenceDesignators?: string[] }[];
}
export class CircuitHubHttpError extends Schema.TaggedError<CircuitHubHttpError>()(
  "CircuitHubHttpError",
  {
    status: Schema.Number,
    operation: Schema.optional(Schema.String),
    detail: Schema.optional(Schema.String),
    code: Schema.optional(Schema.String),
  },
) {
  override get message() {
    if (this.status === 401)
      return "CircuitHub did not accept this access token. Try signing in again if the problem continues.";
    const operation = this.operation ? ` ${this.operation}` : " the request";
    const code = this.code ? ` [${this.code}]` : "";
    const detail = this.detail ? `: ${this.detail}` : ". Please try again.";
    return `CircuitHub rejected${operation} (HTTP ${this.status})${code}${detail}`;
  }
}

export function parseExportClassification(
  value: string,
): { tag: "EAR99" | "NotExportControlled" } | { tag: "ECCN"; contents: string } {
  const classification = value.trim();
  if (classification === "EAR99" || classification === "NotExportControlled")
    return { tag: classification };
  if (/^[0-9][A-E][0-9]{3}(?:\.[A-Za-z0-9]+)*$/i.test(classification))
    return { tag: "ECCN", contents: classification };
  throw new Error("Choose EAR99, NotExportControlled, or enter an ECCN such as 3A001.");
}

export function createApi({
  auth,
  signal,
  fetch: fetchFn = globalThis.fetch,
}: {
  readonly auth: string | ((options: { rejected?: string }) => Promise<string>);
  readonly signal: AbortSignal;
  readonly fetch?: typeof fetch | undefined;
}) {
  async function call<T>({
    method,
    path,
    body,
  }: {
    method: string;
    path: string;
    body?: unknown;
  }): Promise<T> {
    signal.throwIfAborted();
    const token = typeof auth === "string" ? auth : await auth({});
    signal.throwIfAborted();
    const send = (token: string) =>
      fetchFn(`https://api.circuithub.com/v1${path}`, {
        method,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    let response = await send(token);
    let usedToken = token;
    if (
      typeof auth !== "string" &&
      response.status === 401 &&
      /invalid_token/.test(response.headers.get("WWW-Authenticate") ?? "")
    ) {
      await response.body?.cancel();
      usedToken = await auth({ rejected: token });
      signal.throwIfAborted();
      response = await send(usedToken);
    }
    if (!response.ok) {
      let detail: string | undefined;
      let code: string | undefined;
      try {
        const text = await response.text();
        let message: unknown;
        let errorCode: unknown;
        try {
          const body = JSON.parse(text) as
            | {
                error?: string | { message?: unknown; code?: unknown };
                message?: unknown;
                code?: unknown;
              }
            | string;
          if (typeof body === "string") message = body;
          else if (body !== null) {
            const nested =
              typeof body.error === "object" && body.error !== null ? body.error : null;
            message = nested?.message ?? body.message ?? body.error;
            errorCode = nested?.code ?? body.code;
          }
        } catch {
          if (
            /^text\/plain(?:;|$)/i.test(response.headers.get("content-type") ?? "") &&
            !/^\s*<(?:!doctype|html|head|body)\b/i.test(text)
          )
            message = text;
        }
        if (response.status < 500 && response.status !== 401) {
          if (typeof errorCode === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(errorCode))
            code = errorCode;
          if (typeof message === "string") {
            detail = message
              .replaceAll(token, "[redacted]")
              .replaceAll(usedToken, "[redacted]")
              .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
              .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]")
              .replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]")
              .replace(/\p{Cc}/gu, " ")
              .trim()
              .slice(0, 500);
          }
        }
      } catch {
        /* Unreadable error bodies never replace the HTTP failure. */
      }
      throw new CircuitHubHttpError({
        status: response.status,
        operation: `${method} ${path}`,
        ...(detail ? { detail } : {}),
        ...(code ? { code } : {}),
      });
    }
    return (await response.json()) as T;
  }
  return {
    workspaces: () =>
      call<{ workspaces: { slug: string; name?: string }[] }>({
        method: "GET",
        path: "/workspaces",
      }),
    uploads: (workspace: string, files: { filename: string; size: number }[]) =>
      call<{ uploads: Upload[] }>({
        method: "POST",
        path: "/projects/upload-urls",
        body: { workspace, files },
      }),
    upload: async (upload: Upload, content: Uint8Array) => {
      const url = new URL(upload.uploadUrl);
      if (url.protocol !== "https:") throw new Error("CircuitHub returned an unsafe upload URL.");
      // Presigned storage URLs use their own headers, never the CircuitHub bearer token.
      const response = await fetchFn(url, {
        method: "PUT",
        signal,
        headers: Object.fromEntries(upload.headers ?? []),
        body: content as NonNullable<RequestInit["body"]>,
      });
      if (!response.ok) throw new Error(`Could not upload ${upload.filename} to CircuitHub.`);
    },
    create: (input: {
      name: string;
      workspace: string;
      exportClassification: string;
      files: { filename: string; objectKey: string }[];
    }) =>
      call<{ projectId: number; revisionId: number }>({
        method: "POST",
        path: "/projects",
        body: {
          ...input,
          exportClassification: parseExportClassification(input.exportClassification),
        },
      }),
    revision: (projectId: number, files: { filename: string; objectKey: string }[]) =>
      call<{ projectId: number; revisionId: number }>({
        method: "POST",
        path: `/projects/${projectId}/revisions`,
        body: {
          files,
        },
      }),
    status: (projectId: number) =>
      call<{ status: string }>({ method: "GET", path: `/projects/${projectId}/status` }),
    board: (revisionId: number) =>
      call<Board>({ method: "GET", path: `/revisions/${revisionId}/board` }),
    quote: (revisionId: number, quantity: number) =>
      call<Quote>({ method: "POST", path: "/quotes", body: { revisionId, quantity } }),
    bom: (projectId: number) => call<Bom>({ method: "GET", path: `/projects/${projectId}/bom` }),
  };
}

export const isBoardMeasured = (board: Board) =>
  Boolean(
    board.hasCamReport && (board.spec?.minPitchMM ?? 0) > 0 && board.spec?.minHoleSizeMM != null,
  );

export function checkoutUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      (url.hostname === "circuithub.com" || url.hostname.endsWith(".circuithub.com")) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const isCircuitHubHttpError = Schema.is(CircuitHubHttpError);
export const isProjectNameConflict = (error: unknown): boolean =>
  isCircuitHubHttpError(error) &&
  (error.status === 400 || error.status === 409) &&
  error.operation === "POST /projects" &&
  /project.*nam.*(?:already exists|already taken|is taken)/i.test(error.detail ?? "");
