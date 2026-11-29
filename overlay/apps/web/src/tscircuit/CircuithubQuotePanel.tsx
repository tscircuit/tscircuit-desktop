import type {
  CircuithubAccount,
  CircuithubWorkspace,
  CircuithubQuoteResult,
  CircuithubRequest,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  ExternalLinkIcon,
  CheckCircle2Icon,
  CircuitBoardIcon,
  PackageIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "~/components/ui/dialog";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { requestCircuithubBrowser } from "./circuithubBrowser";
import type { OrderFileContents } from "./orderFiles";
import {
  chooseCircuithubWorkspace,
  isCircuithubPriceReady,
  parseCircuithubQuantities,
  quotePrice,
} from "./circuithubQuote";

const CLASSIFICATIONS = [
  { value: "EAR99", label: "EAR99" },
  { value: "NotExportControlled", label: "Not export controlled" },
  { value: "other", label: "Other classification (ECCN)" },
];
const WORKSPACE_KEY = "tscircuit-desktop:circuithub-workspace";
const ACCOUNT: CircuithubAccount = {
  connected: false,
  displayName: null,
  expiresAt: null,
  loginPending: false,
  persistent: false,
  progress: null,
};

export function CircuithubQuotePanel(props: {
  readonly visible?: boolean;
  readonly projectName: string;
  readonly run: number;
  readonly circuitJsonText: string | null;
  readonly ready: boolean;
  readonly files: () => Promise<OrderFileContents>;
}) {
  const nativeApi = window.desktopBridge?.circuithub;
  const api = nativeApi ?? requestCircuithubBrowser;
  const browserMode = nativeApi === undefined;
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [namingProject, setNamingProject] = useState(false);
  const [projectTitle, setProjectTitle] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const active = props.visible ?? true;
  const [account, setAccount] = useState(ACCOUNT);
  const [workspace, setWorkspace] = useState(
    () => getLocalStorageItem(WORKSPACE_KEY, Schema.String) ?? "",
  );
  const [quantities, setQuantities] = useState("1,5,10");
  const [classificationChoice, setClassificationChoice] = useState("EAR99");
  const [customClassification, setCustomClassification] = useState("");
  const classification =
    classificationChoice === "other" ? customClassification : classificationChoice;
  const [workspaces, setWorkspaces] = useState<readonly CircuithubWorkspace[]>([]);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [workspaceRefresh, setWorkspaceRefresh] = useState(0);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    readonly quote: CircuithubQuoteResult;
    readonly run: number;
    readonly circuitJsonText: string | null;
  } | null>(null);
  const readOnly = account.scope != null && !account.scope.split(/\s+/).includes("design");
  const quoteAttempt = useRef(0);
  const id = useId();
  const stale =
    result !== null &&
    (result.run !== props.run || result.circuitJsonText !== props.circuitJsonText || !props.ready);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads native account and import progress; credentials never cross the bridge
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const response = await api({ action: "status" });
        if (!disposed) {
          setAccount(response.account);
          setAuthorizationUrl(
            "authorizationUrl" in response && typeof response.authorizationUrl === "string"
              ? response.authorizationUrl
              : null,
          );
          if (response.error) setError(response.error);
        }
      } catch {
        if (!disposed)
          setError(
            "Could not access CircuitHub account settings. Check your workspace connection and account-management permissions.",
          );
      }
      reading = false;
    };
    void read();
    const interval = window.setInterval(() => void read(), 2000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [active, api]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads account-owned workspaces after sign-in; discards responses after account changes
  useEffect(() => {
    if (!active || !account.connected) return;
    let disposed = false;
    void Promise.resolve()
      .then(() => {
        if (disposed) return;
        setLoadingWorkspaces(true);
        setWorkspaceError(null);
        setWorkspaces([]);
        return api({ action: "workspaces" });
      })
      .then((response) => {
        if (disposed || !response) return;
        setAccount(response.account);
        setLoadingWorkspaces(false);
        if (!response.ok) {
          setWorkspaceError(response.error ?? "Could not load your CircuitHub workspaces.");
          return;
        }
        const choices = response.workspaces ?? [];
        setWorkspaces(choices);
        setWorkspace((previous) => chooseCircuithubWorkspace(choices, previous));
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setLoadingWorkspaces(false);
          setWorkspaceError(
            error instanceof Error ? error.message : "Could not load your CircuitHub workspaces.",
          );
        }
      });
    return () => {
      disposed = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- workspaceRefresh explicitly retries loading the account-owned workspace list
  }, [active, account.connected, workspaceRefresh, api]);

  const invoke = async (request: CircuithubRequest) => {
    const response = await api(request);
    setAccount(response.account);
    setAuthorizationUrl(
      "authorizationUrl" in response && typeof response.authorizationUrl === "string"
        ? response.authorizationUrl
        : null,
    );
    if (!response.ok) {
      if (response.errorCode === "project_name_conflict") {
        setNameError(
          "A project with this name already exists in this workspace. Choose another name.",
        );
        setNamingProject(true);
      }
      throw new Error(response.error ?? "CircuitHub could not complete this request.");
    }
    return response;
  };
  const accountAction = async (action: "login" | "logout" | "cancel") => {
    setError(null);
    if (action === "cancel" || action === "logout") quoteAttempt.current += 1;
    try {
      await invoke({ action });
      if (action === "logout") {
        setResult(null);
        setProjectId("");
        setWorkspaces([]);
        setWorkspaceError(null);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "CircuitHub sign-in failed.");
    }
  };
  const getQuote = async (refresh: boolean) => {
    const attempt = ++quoteAttempt.current;
    setBusy(true);
    setError(null);
    const snapshot = { run: props.run, circuitJsonText: props.circuitJsonText };
    const runQuote = async () => {
      const counts = parseCircuithubQuantities(quantities);
      let request: CircuithubRequest;
      if (refresh && result) {
        request = {
          action: "refresh",
          quantities: counts,
          projectId: result.quote.projectId,
          revisionId: result.quote.revisionId,
        };
      } else {
        const existingProject = projectId.trim() === "" ? null : Number(projectId);
        if (
          existingProject !== null &&
          (!Number.isSafeInteger(existingProject) || existingProject < 1)
        )
          throw new Error("Enter a valid CircuitHub project ID.");
        if (!workspace.trim()) throw new Error("Enter your CircuitHub workspace slug.");
        if (existingProject === null && !classification.trim())
          throw new Error(
            "Enter the board's export classification, or use an existing CircuitHub project.",
          );
        const files = await props.files();
        if (attempt !== quoteAttempt.current) return;
        request = {
          action: "create",
          workspace: workspace.trim(),
          projectName: props.projectName,
          projectTitle: projectTitle.trim(),
          exportClassification: classification.trim(),
          projectId: existingProject,
          quantities: counts,
          files: Object.entries(files).map(([filename, content]) => ({ filename, content })),
        };
      }
      const response = await invoke(request);
      if (response.quote) {
        setResult({
          quote: response.quote,
          ...(refresh && result
            ? { run: result.run, circuitJsonText: result.circuitJsonText }
            : snapshot),
        });
        setProjectId(String(response.quote.projectId));
        setLocalStorageItem(WORKSPACE_KEY, workspace.trim(), Schema.String);
      }
    };
    try {
      await runQuote();
    } catch (error) {
      setError(error instanceof Error ? error.message : "CircuitHub could not quote this board.");
    }
    setBusy(false);
  };

  return (
    <section aria-label="CircuitHub manufacturing" className="flex min-w-0 flex-col gap-6">
      <Dialog open={active && namingProject} onOpenChange={setNamingProject}>
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!projectTitle.trim()) return;
              setNamingProject(false);
              setNameError(null);
              void getQuote(false);
            }}
          >
            <DialogHeader>
              <DialogTitle>Name your CircuitHub project</DialogTitle>
              <DialogDescription>
                Choose a name that is unique in this CircuitHub workspace.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2 px-6 py-3">
              <label htmlFor={`${id}-project-title`}>CircuitHub project name</label>
              <Input
                id={`${id}-project-title`}
                value={projectTitle}
                maxLength={100}
                placeholder="For example, Motor controller v2"
                autoFocus
                aria-invalid={nameError !== null}
                aria-describedby={nameError ? `${id}-name-error` : undefined}
                onChange={(event) => {
                  setProjectTitle(event.target.value);
                  setNameError(null);
                }}
              />
              {nameError ? (
                <p id={`${id}-name-error`} role="alert" className="text-sm text-destructive">
                  {nameError}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setNamingProject(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!projectTitle.trim() || busy || !props.ready}>
                Create project and get quote
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <section
        aria-labelledby={`${id}-account-title`}
        className="rounded-xl border bg-card shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted/40">
              <ShieldCheckIcon aria-hidden className="size-5 text-muted-foreground" />
            </div>
            <div>
              <h3 id={`${id}-account-title`} className="font-medium text-sm">
                CircuitHub account
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {account.connected
                  ? `Signed in${account.displayName ? ` as ${account.displayName}` : ""}`
                  : account.loginPending
                    ? "Waiting for authorization in your browser"
                    : "Connect your account to get manufacturing quotes"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {account.connected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/20 bg-success/10 px-2.5 py-1 text-xs text-success-foreground">
                <CheckCircle2Icon aria-hidden className="size-3" />
                Connected
              </span>
            ) : null}
            {account.connected ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || account.progress !== null}
                onClick={() => void accountAction("logout")}
              >
                Disconnect
              </Button>
            ) : account.loginPending ? (
              <Button variant="outline" size="sm" onClick={() => void accountAction("cancel")}>
                Cancel sign-in
              </Button>
            ) : (
              <Button size="sm" onClick={() => void accountAction("login")}>
                Sign in to CircuitHub
              </Button>
            )}
          </div>
        </div>
        {browserMode && account.loginPending && authorizationUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/20 px-5 py-4">
            <p className="max-w-md text-xs text-muted-foreground">
              Approve access in your browser. This tab connects automatically when authorization is
              complete.
            </p>
            <a
              href={authorizationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            >
              Authorize CircuitHub
              <ExternalLinkIcon aria-hidden className="size-3.5" />
            </a>
          </div>
        ) : null}
        {account.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground">
            <span>
              {readOnly
                ? "Read-only access · Engineering access is needed for quotes"
                : "Engineering access · Quotes only; no orders are placed"}
            </span>
            <a
              href="https://app.circuithub.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-foreground"
            >
              Open CircuitHub dashboard
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
            {!account.persistent ? (
              <p className="w-full text-xs">
                {browserMode
                  ? "Connected for this workspace session. Sign in again if the workspace restarts."
                  : "Your OS keychain is unavailable. This connection lasts until you close the app."}
              </p>
            ) : null}
            {readOnly ? (
              <p className="w-full">
                Enable Engineering access under CircuitHub Settings → Connected apps, then reconnect
                to request quotes.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby={`${id}-settings-title`}
        className="rounded-xl border bg-card shadow-sm"
      >
        <div className="flex items-center gap-3 border-b px-5 py-4">
          <CircuitBoardIcon aria-hidden className="size-4 text-muted-foreground" />
          <div>
            <h3 id={`${id}-settings-title`} className="font-medium text-sm">
              Quote details
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Choose where to upload your board and compare production quantities.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-5 p-5">
          {account.connected ? (
            <>
              {" "}
              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <label htmlFor={`${id}-workspace`}>Workspace</label>
                  <Select
                    value={
                      workspaces.some((choice) => choice.slug === workspace) ? workspace : null
                    }
                    disabled={busy || loadingWorkspaces || workspaces.length === 0}
                    items={workspaces.map((choice) => ({
                      value: choice.slug,
                      label:
                        choice.name === choice.slug
                          ? choice.slug
                          : `${choice.name} (${choice.slug})`,
                    }))}
                    onValueChange={(value) => setWorkspace(value ?? "")}
                  >
                    <SelectTrigger id={`${id}-workspace`} aria-label="Workspace">
                      <SelectValue
                        placeholder={
                          loadingWorkspaces
                            ? "Loading workspaces…"
                            : workspaceError
                              ? "Couldn't load workspaces"
                              : workspaces.length === 0
                                ? "No workspaces available"
                                : "Choose a workspace"
                        }
                      />
                    </SelectTrigger>
                    <SelectPopup>
                      {workspaces.map((choice) => (
                        <SelectItem key={choice.slug} value={choice.slug}>
                          {choice.name === choice.slug
                            ? choice.slug
                            : `${choice.name} (${choice.slug})`}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy || loadingWorkspaces}
                    onClick={() => setWorkspaceRefresh((value) => value + 1)}
                  >
                    {workspaceError ? "Retry loading workspaces" : "Refresh workspaces"}
                  </Button>
                  {workspaceError ? (
                    <p role="alert" className="text-xs">
                      {workspaceError}
                    </p>
                  ) : !loadingWorkspaces && workspaces.length === 0 ? (
                    <p className="text-muted-foreground text-xs">
                      Create or join a workspace in CircuitHub, then refresh this list.
                    </p>
                  ) : null}
                </div>
                <label className="flex flex-col gap-2" htmlFor={`${id}-quantities`}>
                  Board quantities
                  <Input
                    id={`${id}-quantities`}
                    value={quantities}
                    onChange={(event) => setQuantities(event.target.value)}
                    placeholder="1,5,10"
                    disabled={busy}
                  />
                </label>
                <label className="flex flex-col gap-2" htmlFor={`${id}-project`}>
                  Existing project ID (optional)
                  <Input
                    id={`${id}-project`}
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                    inputMode="numeric"
                    disabled={busy}
                  />
                </label>
                <div className="flex flex-col gap-2">
                  <label htmlFor={`${id}-classification`}>Export classification</label>
                  <Select
                    value={classificationChoice}
                    items={CLASSIFICATIONS}
                    disabled={busy}
                    onValueChange={(value) => {
                      if (value !== null) setClassificationChoice(value);
                    }}
                  >
                    <SelectTrigger id={`${id}-classification`} aria-label="Export classification">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {CLASSIFICATIONS.map((choice) => (
                        <SelectItem key={choice.value} value={choice.value}>
                          {choice.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {classificationChoice === "other" ? (
                    <>
                      <label htmlFor={`${id}-custom-classification`}>
                        Custom export classification
                      </label>
                      <Input
                        id={`${id}-custom-classification`}
                        value={customClassification}
                        onChange={(event) => setCustomClassification(event.target.value)}
                        placeholder="ECCN, for example 3A001"
                        disabled={busy}
                      />
                    </>
                  ) : null}
                </div>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                Your complete KiCad design is uploaded to the selected workspace. Requesting a quote
                does not place an order.
              </p>
              {!props.ready ? (
                <p className="text-muted-foreground text-xs">
                  Wait for the board to finish building and resolve its errors before requesting a
                  quote.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={
                    busy ||
                    account.progress !== null ||
                    !props.ready ||
                    loadingWorkspaces ||
                    !workspaces.some((choice) => choice.slug === workspace) ||
                    readOnly ||
                    (!projectId.trim() && !classification.trim())
                  }
                  onClick={() => {
                    if (!projectId.trim()) {
                      setNameError(null);
                      setNamingProject(true);
                    } else void getQuote(false);
                  }}
                >
                  {projectId ? "Quote new revision" : "Get quote"}
                </Button>
                {result ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || account.progress !== null || readOnly}
                    onClick={() => void getQuote(true)}
                  >
                    Refresh prices
                  </Button>
                ) : null}
                {busy || account.progress !== null ? (
                  <>
                    <Spinner className="size-4" />
                    <span className="text-muted-foreground text-xs">
                      {account.progress ?? "Preparing quote"}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => void accountAction("cancel")}>
                      Cancel
                    </Button>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <p className="py-3 text-sm text-muted-foreground">
              Sign in to select a workspace and prepare your quote.
            </p>
          )}
        </div>
      </section>
      {error ? (
        <Alert variant="error">
          <AlertTitle>CircuitHub needs attention</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <section
        aria-labelledby={`${id}-results-title`}
        className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex items-center gap-3">
            <PackageIcon aria-hidden className="size-4 text-muted-foreground" />
            <div>
              <h3 id={`${id}-results-title`} className="font-medium text-sm">
                Manufacturing quotes
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {result
                  ? `Project ${result.quote.projectId} · revision ${result.quote.revisionId}`
                  : "Compare pricing, production services, and ship dates"}
              </p>
            </div>
          </div>
          {result ? (
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              {result.quote.camReady ? "Board checks complete" : "Board checks pending"}
            </span>
          ) : null}
        </div>
        {stale ? (
          <div
            role="status"
            className="border-b bg-warning/10 px-5 py-3 text-xs text-warning-foreground"
          >
            Quote is for an earlier version of this board. Quote a new revision to include your
            latest changes.
          </div>
        ) : null}
        {result &&
        ((result.quote.quotes.length === 0 && !result.quote.camReady) ||
          result.quote.quotes.some(
            (quote) =>
              quote.status !== "manual_quote_required" &&
              !isCircuithubPriceReady(result.quote.camReady, quote.status),
          )) ? (
          <p role="status" className="border-b bg-muted/30 px-5 py-3 text-xs text-muted-foreground">
            Preliminary prices: CircuitHub has not confirmed completed checks and pricing for all
            quotes. Prices may change. Refresh for updated prices.
          </p>
        ) : null}
        <div
          className="overflow-x-auto"
          role="region"
          aria-label="Manufacturing quote comparison"
          tabIndex={0}
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <caption className="sr-only">
              CircuitHub manufacturing quotes by quantity and service
            </caption>
            <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">
                  Quantity
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Service
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  Unit price
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  Total
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Ships
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Status
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  <span className="sr-only">Review quote</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {result && result.quote.quotes.length > 0 ? (
                result.quote.quotes.map((quote) =>
                  quote.offers.length === 0 ? (
                    <tr key={quote.id}>
                      <th scope="row" className="px-5 py-4 font-medium tabular-nums">
                        {quote.quantity} boards
                      </th>
                      <td colSpan={6} className="px-4 py-4 text-xs text-muted-foreground">
                        {quote.status === "manual_quote_required" ? (
                          <div className="space-y-2">
                            <p className="font-medium text-foreground">Manual quote required</p>
                            <p>
                              Contact CircuitHub for manual review. Requesting this quote again will
                              not resolve the review.
                            </p>
                            {(quote.manualQuoteReasons ?? []).map((reason) => (
                              <p key={reason.code}>{reason.message || reason.code}</p>
                            ))}
                          </div>
                        ) : (
                          <>
                            No offers available yet · {quote.status || "Pending"}. Refresh after
                            CircuitHub finishes processing.
                          </>
                        )}
                      </td>
                    </tr>
                  ) : (
                    quote.offers.map((offer) => {
                      const ready = isCircuithubPriceReady(result.quote.camReady, quote.status);
                      return (
                        <tr key={`${quote.id}:${offer.id}`} className="hover:bg-muted/20">
                          <th
                            scope="row"
                            className="whitespace-nowrap px-5 py-4 font-medium tabular-nums"
                          >
                            {quote.quantity} boards
                          </th>
                          <td className="px-4 py-4">{offer.service}</td>
                          <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums">
                            {offer.unitPrice
                              ? quotePrice(offer.unitPrice, quote.currency)
                              : "Not available"}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 text-right font-semibold tabular-nums">
                            {quotePrice(offer.total, quote.currency)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 text-xs text-muted-foreground">
                            {offer.ships ?? "Not available"}
                          </td>
                          <td className="px-4 py-4">
                            <span
                              aria-label={`Quote status: ${quote.status || "unknown"}`}
                              className={cn(
                                "inline-flex whitespace-nowrap rounded-full px-2 py-1 text-xs",
                                ready
                                  ? "bg-success/10 text-success-foreground"
                                  : "bg-warning/10 text-warning-foreground",
                              )}
                            >
                              {ready ? "Prices ready" : "Preliminary"}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-5 py-4 text-right">
                            {offer.checkoutUrl && quote.orderable && ready ? (
                              <a
                                href={offer.checkoutUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                              >
                                Review in CircuitHub
                                <ExternalLinkIcon aria-hidden className="size-3" />
                              </a>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {!ready
                                  ? "Awaiting checks"
                                  : !quote.orderable
                                    ? "Not orderable"
                                    : "No review link"}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  ),
                )
              ) : (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center">
                    <PackageIcon
                      aria-hidden
                      className="mx-auto mb-3 size-7 text-muted-foreground/50"
                    />
                    <p className="text-sm font-medium">
                      {busy
                        ? "Preparing your manufacturing quote"
                        : result
                          ? "Your board is being processed"
                          : "Your quotes will appear here"}
                    </p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
                      {result
                        ? "Refresh prices after CircuitHub finishes checking the design."
                        : "Choose your workspace and quantities, then request a quote to compare manufacturing options."}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {result &&
        (result.quote.unresolvedParts.length > 0 ||
          result.quote.quotes.some((quote) => quote.blockers.length > 0)) ? (
          <div className="space-y-2 border-t bg-warning/5 px-5 py-4 text-xs">
            <h4 className="font-medium">Design needs attention</h4>
            {result.quote.unresolvedParts.length > 0 ? (
              <p>Parts needing attention: {result.quote.unresolvedParts.join(", ")}</p>
            ) : null}
            {result.quote.quotes
              .filter((quote) => quote.blockers.length > 0)
              .map((quote) => (
                <p key={quote.id}>
                  {quote.quantity} boards · Cannot order yet: {quote.blockers.join(", ")}
                </p>
              ))}
          </div>
        ) : null}
        <p className="border-t px-5 py-3 text-xs text-muted-foreground">
          Review final availability and pricing in CircuitHub before ordering.
        </p>
      </section>
    </section>
  );
}
