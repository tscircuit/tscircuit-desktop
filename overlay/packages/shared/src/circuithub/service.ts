// @effect-diagnostics globalTimers:off -- Abortable native fetch workflow schedules its import polling outside Effect fibers.
import { offerPrice } from "./offer-price.ts";
import * as Schema from "effect/Schema";
import { CircuithubQuoteResult as QuoteResultSchema } from "@t3tools/contracts";
import type {
  CircuithubAccount,
  CircuithubWorkspace,
  CircuithubQuoteResult,
  CircuithubRequest,
  CircuithubResponse,
} from "@t3tools/contracts";
import {
  createApi,
  checkoutUrl,
  isBoardMeasured,
  parseExportClassification,
  isProjectNameConflict,
  isUnfinishedImport,
  isAmbiguousImport,
  type SessionImported,
  formatImportAssumption,
} from "./api.ts";
import { startLogin } from "./login.ts";
import { createOAuthAccount } from "./oauth.ts";

interface Options {
  readonly readSession: () => Promise<string | null>;
  readonly writeSession: (token: string) => Promise<boolean>;
  readonly clearSession: () => Promise<void>;
  readonly openBrowser: (url: string) => Promise<boolean>;
  readonly fetch?: typeof fetch;
  readonly login?: typeof startLogin;
  readonly pause?: (signal: AbortSignal) => Promise<void>;
}

class QuoteFailure extends Schema.TaggedError<QuoteFailure>()("CircuithubQuoteFailure", {
  message: Schema.String,
  partial: Schema.NullOr(QuoteResultSchema),
  cause: Schema.Defect(),
}) {}
const isQuoteFailure = Schema.is(QuoteFailure);

function revisionCheckpoint(options: {
  projectId: number;
  revisionId: number;
  quantities: readonly number[];
}): CircuithubQuoteResult {
  return {
    projectId: options.projectId,
    revisionId: options.revisionId,
    camReady: false,
    quotes: [],
    unresolvedParts: [],
    requestedQuantities: [...new Set(options.quantities)],
    pendingQuantities: [...new Set(options.quantities)],
  };
}

const pause = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 3000);
    signal.addEventListener("abort", abort, { once: true });
  });

export function validateProject(input: Extract<CircuithubRequest, { action: "create" }>): void {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.workspace))
    throw new Error("Enter your CircuitHub workspace slug.");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.projectName))
    throw new Error("Project names may contain letters, numbers, hyphens and underscores.");
  if (input.projectId === null && !input.exportClassification.trim())
    throw new Error(
      "Enter the board's export classification, or use an existing CircuitHub project.",
    );
  if (input.exportClassification.trim()) parseExportClassification(input.exportClassification);
  const title = (input.projectTitle ?? input.projectName).trim();
  if (input.projectId === null && (!title || title.length > 100 || /\p{Cc}/u.test(title)))
    throw new Error("Enter a CircuitHub project name between 1 and 100 characters.");
  const names = new Set<string>();
  let bytes = 0;
  for (const file of input.files) {
    if (
      !/^[A-Za-z0-9_.-]+\.(kicad_pcb|kicad_sch|kicad_pro|kicad_sym)$/.test(file.filename) ||
      file.filename.startsWith(".") ||
      names.has(file.filename)
    )
      throw new Error("The CircuitHub export contains an invalid or duplicate filename.");
    names.add(file.filename);
    bytes += new TextEncoder().encode(file.content).length;
  }
  if (bytes > 25_000_000)
    throw new Error("The CircuitHub project is too large to upload (25 MB maximum).");
  for (const ext of ["kicad_pcb", "kicad_sch", "kicad_pro"]) {
    if (!names.has(`${input.projectName}.${ext}`))
      throw new Error("CircuitHub needs the complete KiCad project, board and schematic.");
  }
}

export function createCircuithubService(options: Options) {
  const oauth = createOAuthAccount({
    read: options.readSession,
    write: options.writeSession,
    clear: options.clearSession,
    fetch: options.fetch ?? globalThis.fetch,
  });
  let login: Awaited<ReturnType<typeof startLogin>> | null = null;
  let generation = 0;
  let loginCompletion: Promise<void> | null = null;
  let progress: string | null = null;
  let active: AbortController | null = null;
  let authError: string | null = null;
  const load = () => oauth.load();
  const account = (): CircuithubAccount => ({
    connected: oauth.current !== null,
    displayName: null,
    expiresAt: oauth.current?.expiresAt ?? null,
    scope: oauth.current?.scope ?? null,
    persistent: oauth.persistent,
    loginPending: login !== null,
    progress,
  });
  const apiFor = (signal: AbortSignal, expected: number) =>
    createApi({
      auth: async (request) => {
        if (expected !== generation)
          throw new Error("The CircuitHub account changed. Please try again.");
        const token = await oauth.accessToken(request);
        if (expected !== generation)
          throw new Error("The CircuitHub account changed. Please try again.");
        return token;
      },
      signal: signal,
      fetch: options.fetch,
    });
  const resetLogin = () => {
    generation += 1;
    login?.close();
    login = null;
    loginCompletion = null;
  };
  const logout = async () => {
    resetLogin();
    active?.abort();
    await oauth.disconnect();
    authError = null;
  };
  async function beginLogin(callbackUri?: string) {
    if (login || account().connected) return;
    if (active) throw new Error("Cancel the running quote before changing accounts.");
    authError = null;
    const attempt = ++generation;
    const session = await (options.login ?? startLogin)(options.fetch, callbackUri);
    if (attempt !== generation) {
      session.close();
      return;
    }
    login = session;
    loginCompletion = session.credentials
      .then(async (received) => {
        if (attempt !== generation) return;
        await oauth.connect(received, () => attempt === generation);
        if (attempt !== generation) return;
        authError = null;
      })
      .catch(() => {
        if (attempt === generation)
          authError = "CircuitHub sign-in did not complete. Please try again.";
      })
      .finally(() => {
        session.close();
        if (attempt === generation) {
          login = null;
          loginCompletion = null;
        }
      });
    try {
      if (!(await options.openBrowser(session.url)))
        throw new Error("Could not open CircuitHub sign-in in your browser.");
    } catch (error) {
      resetLogin();
      throw error;
    }
  }

  async function listWorkspaces(): Promise<readonly CircuithubWorkspace[]> {
    if (!oauth.current) throw new Error("Sign in to CircuitHub to load your workspaces.");
    const accountGeneration = generation;
    try {
      const result = await apiFor(AbortSignal.timeout(30_000), accountGeneration).workspaces();
      if (accountGeneration !== generation)
        throw new Error("The CircuitHub account changed. Reload workspaces.");
      if (!Array.isArray(result.workspaces))
        throw new Error("CircuitHub returned an invalid workspace list.");
      return result.workspaces.map((workspace) => {
        if (typeof workspace.slug !== "string" || !workspace.slug.trim())
          throw new Error("CircuitHub returned a workspace without a slug.");
        return {
          slug: workspace.slug,
          name:
            typeof workspace.name === "string" && workspace.name.trim()
              ? workspace.name
              : workspace.slug,
        };
      });
    } catch (error) {
      if (accountGeneration !== generation)
        throw new Error("The CircuitHub account changed. Reload workspaces.", { cause: error });
      throw error;
    }
  }

  async function quote(
    request: Extract<CircuithubRequest, { action: "create" | "refresh" }>,
  ): Promise<CircuithubQuoteResult> {
    if (active) throw new Error("A CircuitHub quote is already running.");
    if (!oauth.current) throw new Error("Sign in to CircuitHub before requesting a quote.");
    if (!oauth.current.scope.split(/\s+/).includes("design"))
      throw new Error(
        "CircuitHub only allowed reading. Enable Engineering access under CircuitHub Settings → Connected apps, or disconnect and sign in again choosing Engineering.",
      );
    if (request.action === "create") validateProject(request);
    const controller = new AbortController();
    const requestGeneration = generation;
    active = controller;
    let signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12 * 60_000)]);
    let api = apiFor(signal, requestGeneration);
    let recovery: CircuithubQuoteResult | null = null;
    const sleep = options.pause ?? pause;
    try {
      let projectId: number;
      let revisionId: number;
      if (request.action === "create") {
        progress = "Uploading the KiCad project";
        const encoded = request.files.map((file) => ({
          filename: file.filename,
          content: new TextEncoder().encode(file.content),
        }));
        const exportClassification = request.exportClassification.trim()
          ? parseExportClassification(request.exportClassification)
          : (await api.project(request.projectId!)).exportClassification;
        if (!exportClassification)
          throw new Error(
            "Set the existing project's export classification in CircuitHub before uploading a revision.",
          );
        const session = await api.createUploadSession({
          workspace: request.workspace,
          files: encoded.map((file) => ({ filename: file.filename, size: file.content.length })),
          exportClassification,
        });
        if (
          !session.sessionId ||
          !Array.isArray(session.uploadUrls) ||
          session.uploadUrls.length !== encoded.length
        )
          throw new Error("CircuitHub did not accept every project file.");
        const seen = new Set<string>();
        for (const upload of session.uploadUrls) {
          const file = encoded.find((file) => file.filename === upload.filename);
          if (!file || seen.has(file.filename) || upload.size !== file.content.length)
            throw new Error("CircuitHub returned unexpected upload files.");
          seen.add(file.filename);
          await api.upload(upload, file.content);
        }
        const target =
          request.projectId !== null
            ? { tag: "existing_project" as const, contents: request.projectId }
            : {
                tag: "new_project" as const,
                contents: (request.projectTitle ?? request.projectName).trim(),
              };
        progress = "CircuitHub is importing the design";
        let imported: SessionImported;
        for (;;) {
          try {
            imported = await api.importUploadSession(session.sessionId, target);
            break;
          } catch (error) {
            if (isUnfinishedImport(error)) {
              await sleep(signal);
              continue;
            }
            if (isAmbiguousImport(error) && !controller.signal.aborted) {
              // A lost answer can follow a successful import. Read before considering another POST.
              const current = await apiFor(
                AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
                requestGeneration,
              ).getUploadSession(session.sessionId);
              if (current.imported) {
                imported = {
                  project: current.imported,
                  importQueued: undefined,
                  assumptions: current.importRequirements.assumptions,
                };
                break;
              }
            }
            throw error;
          }
        }
        const created = imported.project;
        projectId = created.projectId;
        revisionId = created.revisionId;
        if (
          !Number.isSafeInteger(projectId) ||
          projectId < 1 ||
          !Number.isSafeInteger(revisionId) ||
          revisionId < 1
        )
          throw new Error("CircuitHub returned an invalid project revision.");
        recovery = {
          ...revisionCheckpoint({ projectId, revisionId, quantities: request.quantities }),
          importAssumptions: (imported.assumptions ?? []).map(formatImportAssumption),
        };
        if (imported.importQueued === false)
          throw new Error(
            `CircuitHub created project ${projectId}, revision ${revisionId}, but could not queue its import. Contact CircuitHub; do not upload this design again.`,
          );
        progress = "CircuitHub is importing the design";
        for (let attempt = 0; ; attempt += 1) {
          const status = await api.status(projectId);
          if (status.status === "complete") break;
          if (status.status !== "importing")
            throw new Error(
              "CircuitHub could not import this design. Check the KiCad files and try again.",
            );
          if (attempt >= 200)
            throw new Error(
              "CircuitHub's import is taking too long. Open the project in CircuitHub to check its status.",
            );
          await sleep(signal);
        }
      } else {
        projectId = request.projectId;
        revisionId = request.revisionId;
        recovery = revisionCheckpoint({ projectId, revisionId, quantities: request.quantities });
      }
      if (!recovery) throw new Error("CircuitHub did not return a project revision.");
      if (request.action === "create" && request.prepareOnly) return recovery;
      signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      api = apiFor(signal, requestGeneration);
      const board = await api.board(revisionId);
      recovery = { ...recovery, camReady: isBoardMeasured(board) };
      const quotes: CircuithubQuoteResult["quotes"][number][] = [];
      for (const quantity of new Set(request.quantities)) {
        progress = `Fetching prices for ${quantity} boards`;
        // Each vendor quote can take five minutes; no earlier quantity consumes this budget.
        signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6 * 60_000)]);
        api = apiFor(signal, requestGeneration);
        const result = await api.quote(revisionId, quantity);
        quotes.push({
          id: result.id,
          quantity: result.quantity,
          currency: result.currency ?? "USD",
          status: result.status,
          revisionNumber: result.revisionNumber ?? null,
          createdAt: result.createdAt ?? null,
          expiresAt: result.expiresAt ?? null,
          state: result.state ?? null,
          type: result.type ?? null,
          locked: result.locked ?? null,
          superseded: result.superseded ?? null,
          promotions: result.promotions ?? [],
          designFeedback: (result.designFeedback ?? []).map((feedback) => ({
            ...feedback,
            reasons: feedback.reasons ?? [],
            potential: feedback.potential ?? null,
            docsUrl: circuithubDocsUrl(feedback.docsUrl),
          })),
          orderable: result.orderable === true,
          offers: result.offers.map((offer) => {
            const price = offerPrice(offer.price);
            return {
              id: offer.id,
              service: offer.service,
              checkoutUrl: checkoutUrl(offer.checkoutUrl),
              total: price.total,
              unitPrice: price.unitPrice,
              ships: offer.shipDate?.latest ?? offer.shipDate?.earliest ?? null,
              shipDate: offer.shipDate
                ? {
                    earliest: offer.shipDate.earliest ?? null,
                    latest: offer.shipDate.latest ?? null,
                  }
                : null,
              fabricationCountry: offer.fabricationCountry ?? null,
              assemblyLine: offer.assemblyLine ?? null,
              breakdown: {
                lineItems: offer.price.lineItems ?? null,
                // Keep the persisted contract compatible with previously saved quotes.
                manufacturingSubtotal: price.lineItemsTotal,
                discounts: offer.price.discounts ?? null,
                excludes: offer.price.excludes ?? ["shipping", "tax"],
              },
            };
          }),
          blockers: (result.blockers ?? []).map((blocker) => blocker.code),
          blockerDetails: (result.blockers ?? []).map((blocker) => ({
            code: blocker.code,
            bomLineIds: blocker.bomLineIds ?? [],
          })),
          manualQuoteReasons: result.manualQuoteReasons ?? [],
        });
        recovery = {
          ...recovery,
          quotes: [...quotes],
          pendingQuantities: [...new Set(request.quantities)].filter(
            (count) => !quotes.some((quote) => quote.quantity === count),
          ),
        };
      }
      signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      api = apiFor(signal, requestGeneration);
      const bom = await api.bom(projectId);
      signal.throwIfAborted();
      if (requestGeneration !== generation)
        throw new Error("The CircuitHub account changed. Request a new quote.");
      return {
        ...recovery,
        unresolvedParts: bom.bomLines
          .filter((line) => line.status === "unresolved" || line.status === "errored")
          .flatMap((line) => line.placements?.map((p) => p.ref) ?? line.referenceDesignators ?? []),
      };
    } catch (error) {
      const message = signal.aborted
        ? controller.signal.aborted
          ? "CircuitHub quote cancelled. Refresh the saved revision to continue without uploading again."
          : "CircuitHub took too long to respond. The uploaded revision and completed prices are preserved. Refresh this revision to retry."
        : error instanceof Error
          ? error.message
          : "CircuitHub could not complete this request.";
      throw new QuoteFailure({
        message,
        partial:
          requestGeneration === generation && recovery
            ? { ...recovery, recoveryError: message }
            : null,
        cause: error,
      });
    } finally {
      if (active === controller) {
        active = null;
        progress = null;
      }
    }
  }

  return {
    async request(
      request:
        | CircuithubRequest
        | { readonly action: "complete_login"; readonly callbackUrl: string },
      callbackUri?: string,
    ): Promise<CircuithubResponse> {
      try {
        await load();
        let result: CircuithubQuoteResult | null = null;
        let workspaces: readonly CircuithubWorkspace[] | undefined;
        switch (request.action) {
          case "status":
            break;
          case "workspaces":
            workspaces = await listWorkspaces();
            break;
          case "complete_login": {
            const completion = loginCompletion;
            const attempt = generation;
            if (!login || !completion || !login.acceptCallback(request.callbackUrl))
              throw new Error(
                "This callback URL does not match the active CircuitHub sign-in, or its code has expired. Open the authorization link again.",
              );
            await completion;
            if (attempt !== generation) throw new Error("CircuitHub sign-in was cancelled.");
            if (authError) throw new Error(authError);
            break;
          }
          case "login":
            await beginLogin(callbackUri);
            break;
          case "logout":
            await logout();
            break;
          case "cancel":
            if (login !== null) resetLogin();
            active?.abort();
            authError = null;
            break;
          case "create":
          case "refresh":
            result = await quote(request);
            break;
        }
        return {
          ok: true,
          account: account(),
          quote: result,
          error: authError,
          ...(workspaces ? { workspaces } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          ...(isProjectNameConflict(isQuoteFailure(error) ? error.cause : error)
            ? { errorCode: "project_name_conflict" as const }
            : {}),
          account: account(),
          quote: isQuoteFailure(error) ? error.partial : null,
          error:
            error instanceof Error ? error.message : "CircuitHub could not complete this request.",
        };
      }
    },
    get authorizationUrl() {
      return login?.url ?? null;
    },
    close() {
      resetLogin();
      active?.abort();
    },
  };
}

/** Documentation is rendered as a link only for CircuitHub's HTTPS documentation hosts. */
function circuithubDocsUrl(value: string | null): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.hostname === "api.circuithub.com" || url.hostname === "docs.circuithub.com")
      ? url.href
      : null;
  } catch {
    return null;
  }
}
