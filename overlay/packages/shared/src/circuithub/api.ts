import type { CircuithubQuoteMetadata, CircuithubPriceBreakdown } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
/** CircuitHub v1 operations shared with tscircuit/cli's CircuitHub integration (MIT). */
export interface Upload {
  id?: string;
  fileId?: string;
  filename: string;
  uploadUrl: string;
  size: number;
}
type ExportClassification =
  | { tag: "EAR99" | "not_export_controlled" | "ITAR" }
  | { tag: "ECCN"; contents: string };
interface Revision {
  projectId: number;
  revisionId: number;
}
export interface UploadSession {
  sessionId: string;
  uploadUrls: Upload[] | null;
  imported: Revision | null;
  importRequirements: { assumptions: unknown[] };
}
export interface SessionImported {
  project: Revision;
  importQueued: boolean | undefined;
  assumptions: unknown[];
}
interface RevisionResponse {
  projectId: number;
  id?: number;
  revisionId?: number;
}
type UploadSessionResponse = Omit<UploadSession, "sessionId" | "imported"> & {
  id?: string;
  sessionId?: string;
  imported: RevisionResponse | null;
};
type SessionImportedResponse = Omit<SessionImported, "project"> & {
  revision?: RevisionResponse;
  project?: RevisionResponse;
};

// Normalize vendor aliases at the boundary; saved quotes continue to use revisionId.
function normalizeRevision(revision: RevisionResponse | undefined): Revision {
  const revisionId = revision && ("id" in revision ? revision.id : revision.revisionId);
  if (
    !revision ||
    !Number.isSafeInteger(revision.projectId) ||
    revision.projectId < 1 ||
    typeof revisionId !== "number" ||
    !Number.isSafeInteger(revisionId) ||
    revisionId < 1
  )
    throw new Error("CircuitHub returned an invalid project revision.");
  return { projectId: revision.projectId, revisionId };
}

function normalizeUploadSession(session: UploadSessionResponse): UploadSession {
  const sessionId = "id" in session ? session.id : session.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim())
    throw new Error("CircuitHub returned an invalid upload session.");
  return {
    ...session,
    sessionId,
    imported: session.imported == null ? null : normalizeRevision(session.imported),
  };
}

function normalizeSessionImported(imported: SessionImportedResponse): SessionImported {
  return {
    project: normalizeRevision("revision" in imported ? imported.revision : imported.project),
    importQueued: imported.importQueued,
    assumptions: imported.assumptions,
  };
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
  design?: { minPitchMm?: number | null; minHoleSizeMm?: number | null };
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
    blockers: Schema.optional(Schema.Array(Schema.String)),
    unfinishedImport: Schema.optional(Schema.Boolean),
  },
) {
  override get message() {
    if (this.status === 401)
      return "CircuitHub did not accept this access token. Try signing in again if the problem continues.";
    const operation = this.operation ? ` ${this.operation}` : " the request";
    const code = this.code ? ` [${this.code}]` : "";
    const detail = this.detail ? `: ${this.detail}` : ". Please try again.";
    const blockers = this.blockers?.length ? ` Import blockers: ${this.blockers.join(", ")}.` : "";
    return `CircuitHub rejected${operation} (HTTP ${this.status})${code}${detail}${blockers}`;
  }
}

export function parseExportClassification(value: string): ExportClassification {
  const classification = value.trim();
  if (classification === "NotExportControlled") return { tag: "not_export_controlled" };
  if (
    classification === "EAR99" ||
    classification === "not_export_controlled" ||
    classification === "ITAR"
  )
    return { tag: classification };
  if (/^[0-9][A-E][0-9]{3}(?:\.[A-Za-z0-9]+)*$/i.test(classification))
    return { tag: "ECCN", contents: classification.toUpperCase() };
  throw new Error("Choose an export classification or enter an ECCN such as 3A001.");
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
      let blockers: string[] | undefined;
      let unfinishedImport = false;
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
                blockers?: unknown;
              }
            | string;
          if (typeof body === "string") message = body;
          else if (body !== null) {
            const nested =
              typeof body.error === "object" && body.error !== null ? body.error : null;
            message = nested?.message ?? body.message ?? body.error;
            errorCode = nested?.code ?? body.code;
            if (
              response.status === 409 &&
              body.code === "IMPORT_BLOCKED" &&
              Array.isArray(body.blockers)
            ) {
              const tags = body.blockers.map((blocker: unknown) =>
                typeof blocker === "object" &&
                blocker !== null &&
                "tag" in blocker &&
                typeof blocker.tag === "string" &&
                /^[A-Za-z0-9_]{1,80}$/.test(blocker.tag)
                  ? blocker.tag
                  : "Unknown",
              );
              unfinishedImport =
                tags.length === 1 && (tags[0] === "unfinished" || tags[0] === "Unfinished");
              blockers = tags.slice(0, 20);
            }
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
        ...(blockers ? { blockers, unfinishedImport } : {}),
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
    createUploadSession: (input: {
      workspace: string;
      files: { filename: string; size: number }[];
      exportClassification: ExportClassification;
    }) =>
      call<UploadSessionResponse>({
        method: "POST",
        path: `/upload-sessions?workspace=${encodeURIComponent(input.workspace)}`,
        body: { files: input.files, exportClassification: input.exportClassification },
      }).then(normalizeUploadSession),
    getUploadSession: (sessionId: string) =>
      call<UploadSessionResponse>({
        method: "GET",
        path: `/upload-sessions/${encodeURIComponent(sessionId)}`,
      }).then(normalizeUploadSession),
    project: (projectId: number) =>
      call<{
        exportClassification: ExportClassification | { tag: "NotExportControlled" } | null;
      }>({
        method: "GET",
        path: `/projects/${projectId}`,
      }).then((project) => ({
        ...project,
        exportClassification:
          project.exportClassification?.tag === "NotExportControlled"
            ? { tag: "not_export_controlled" as const }
            : project.exportClassification,
      })),
    upload: async (upload: Upload, content: Uint8Array) => {
      const url = new URL(upload.uploadUrl);
      if (url.protocol !== "https:") throw new Error("CircuitHub returned an unsafe upload URL.");
      // Session storage URLs take raw bytes, without headers or the API bearer token.
      const response = await fetchFn(url, {
        method: "PUT",
        signal,
        body: content as NonNullable<RequestInit["body"]>,
      });
      if (!response.ok) throw new Error(`Could not upload ${upload.filename} to CircuitHub.`);
    },
    importUploadSession: (
      sessionId: string,
      target:
        | { tag: "new_project"; contents: string }
        | { tag: "existing_project"; contents: number },
    ) =>
      call<SessionImportedResponse>({
        method: "POST",
        path: `/upload-sessions/${encodeURIComponent(sessionId)}/import`,
        body: { target },
      }).then(normalizeSessionImported),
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
    board.hasCamReport &&
    (board.design?.minPitchMm ?? 0) > 0 &&
    board.design?.minHoleSizeMm != null,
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
export const isUnfinishedImport = (error: unknown): boolean =>
  isCircuitHubHttpError(error) && error.unfinishedImport === true;
export const isAmbiguousImport = (error: unknown): boolean =>
  !isCircuitHubHttpError(error) || error.status >= 500;
export const isProjectNameConflict = (error: unknown): boolean =>
  isCircuitHubHttpError(error) &&
  (error.status === 400 || error.status === 409) &&
  (error.operation === "POST /projects" ||
    /^POST \/upload-sessions\/[^/]+\/import$/.test(error.operation ?? "")) &&
  (error.code === "PROJECT_NAME_TAKEN" ||
    /project.*nam.*(?:already exists|already taken|is taken)/i.test(error.detail ?? ""));

/** Import assumptions are vendor-authored notes, not JSON for users to interpret. */
export function formatImportAssumption(assumption: unknown): string {
  if (typeof assumption === "string" && assumption.trim()) return assumption.trim();
  if (typeof assumption === "object" && assumption !== null && "tag" in assumption) {
    if (
      (assumption.tag === "bom_columns" || assumption.tag === "BomColumns") &&
      "contents" in assumption
    ) {
      const columns = assumption.contents;
      if (
        Array.isArray(columns) &&
        columns.length > 0 &&
        columns.every(
          (column): column is string => typeof column === "string" && Boolean(column.trim()),
        )
      )
        return `BOM columns: ${columns.map((column) => column.trim()).join(", ")}.`;
    }
  }
  return "CircuitHub applied an import assumption that this app does not recognize. Review the import in CircuitHub.";
}
