import type {
  CircuithubAccount,
  CircuithubWorkspace,
  CircuithubQuoteResult,
  CircuithubRequest,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { ExternalLinkIcon } from "lucide-react";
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
import { useNowSecond } from "~/hooks/useNowSecond";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn, randomUUID } from "~/lib/utils";
import type { QuoteHistoryStore, SavedQuote } from "./quoteHistory";
import { requestCircuithubBrowser } from "./circuithubBrowser";
import { CircuithubQuoteDetails, quoteOrigin, quoteShipDates } from "./CircuithubQuoteDetails";
import type { OrderFileContents } from "./orderFiles";
import {
  chooseCircuithubWorkspace,
  isCircuithubPriceReady,
  readCircuithubQuantity,
  mergeCircuithubResults,
  quotePrice,
  effectiveQuoteState,
  safeCircuithubLink,
} from "./circuithubQuote";

const CLASSIFICATIONS = [
  { value: "EAR99", label: "EAR99" },
  { value: "NotExportControlled", label: "Not export controlled" },
  { value: "other", label: "Other classification (ECCN)" },
];
const QUANTITIES = [
  "1",
  "5",
  "10",
  "25",
  "50",
  "100",
  "250",
  "500",
  "1000",
  "2500",
  "5000",
  "10000",
];
const QUANTITY_OPTIONS = [
  ...QUANTITIES.map((value) => ({ value, label: Number(value).toLocaleString() })),
  { value: "custom", label: "Custom quantity" },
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
  readonly history?: QuoteHistoryStore | undefined;
  readonly sourceFile?: string;
  readonly sourceHash?: string | null;
  readonly projectName: string;
  readonly run: number;
  readonly circuitJsonText: string | null;
  readonly ready: boolean;
  readonly files: () => Promise<OrderFileContents>;
}) {
  const now = useNowSecond();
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
  const [quantity, setQuantity] = useState("5");
  const [usingCustomQuantity, setUsingCustomQuantity] = useState(false);
  const boardQuantity = readCircuithubQuantity(quantity);
  const [classificationChoice, setClassificationChoice] = useState("");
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
    readonly sourceHash?: string | null | undefined;
    readonly sourceFile?: string | undefined;
    readonly run: number;
    readonly circuitJsonText: string | null;
  } | null>(null);
  const [savedQuotes, setSavedQuotes] = useState<readonly SavedQuote[]>([]);
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(props.history !== undefined);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [unsavedQuote, setUnsavedQuote] = useState<SavedQuote | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const sourceFile = props.sourceFile ?? props.projectName;
  const selectQuantity = useStableCallback((value: number) => {
    const text = String(value);
    setQuantity(text);
    setUsingCustomQuantity(!QUANTITIES.includes(text));
  });
  const restoreQuote = useStableCallback((record: SavedQuote) => {
    setSelectedSavedId(record.id);
    setResult({
      quote: record.result,
      sourceHash: record.sourceHash,
      sourceFile: record.sourceFile,
      run: 0,
      circuitJsonText: null,
    });
    setProjectId(String(record.result.projectId));
    setWorkspace(record.workspace);
    setProjectTitle(record.projectTitle);
    if (
      CLASSIFICATIONS.some(
        (option) => option.value === record.exportClassification && option.value !== "other",
      )
    ) {
      setClassificationChoice(record.exportClassification);
    } else {
      setClassificationChoice("other");
      setCustomClassification(record.exportClassification);
    }
    const pending = record.result.pendingQuantities ?? [];
    const requested =
      record.result.requestedQuantities ?? record.result.quotes.map((quote) => quote.quantity);
    selectQuantity(
      requested.find((value) => pending.length === 0 || pending.includes(value)) ?? pending[0] ?? 5,
    );
    setError(record.result.recoveryError ?? null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores project-backed quote records independently of sign-in; never writes on load
  useEffect(() => {
    const history = props.history;
    if (!history) return;
    void historyRefresh;
    let disposed = false;
    void Promise.resolve()
      .then(() => {
        if (disposed) return [];
        setLoadingHistory(true);
        setHistoryError(null);
        return history.load();
      })
      .then((records) => {
        if (disposed) return;
        setSavedQuotes(records);
        const latest = records.find((record) => record.sourceFile === sourceFile);
        if (latest) restoreQuote(latest);
      })
      .catch((error: unknown) => {
        if (!disposed)
          setHistoryError(error instanceof Error ? error.message : "Could not load saved quotes.");
      })
      .finally(() => {
        if (!disposed) setLoadingHistory(false);
      });
    return () => {
      disposed = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- historyRefresh explicitly retries the project filesystem read
  }, [props.history, sourceFile, historyRefresh, restoreQuote]);
  const persistQuote = async (record: SavedQuote) => {
    if (!props.history) return true;
    setUnsavedQuote(record);
    try {
      await props.history.save(record);
      setSavedQuotes((previous) => [record, ...previous.filter((saved) => saved.id !== record.id)]);
      setSelectedSavedId(record.id);
      setUnsavedQuote(null);
      setHistoryError(null);
      return true;
    } catch (error) {
      setHistoryError(
        error instanceof Error
          ? error.message
          : "Quote received, but saving to the project failed.",
      );
      return false;
    }
  };
  const readOnly = account.scope != null && !account.scope.split(/\s+/).includes("design");
  const quoteAttempt = useRef(0);
  const cancelledAttempt = useRef<number | null>(null);
  const id = useId();
  const stale =
    result !== null &&
    (!props.ready ||
      (result.sourceFile !== undefined && result.sourceFile !== sourceFile) ||
      (result.sourceHash !== undefined
        ? result.sourceHash === null || result.sourceHash !== props.sourceHash
        : result.run !== props.run || result.circuitJsonText !== props.circuitJsonText));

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
    if (!response.ok && !response.quote) {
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
    if (action === "cancel" || action === "logout") {
      cancelledAttempt.current = action === "cancel" ? quoteAttempt.current : null;
      quoteAttempt.current += 1;
    }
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
    cancelledAttempt.current = null;
    setBusy(true);
    setError(null);
    const snapshot =
      refresh && result
        ? {
            run: result.run,
            circuitJsonText: result.circuitJsonText,
            sourceHash: result.sourceHash,
            sourceFile: result.sourceFile,
          }
        : {
            run: props.run,
            circuitJsonText: props.circuitJsonText,
            sourceHash: props.sourceHash,
            sourceFile,
          };
    let current = refresh && result ? result.quote : null;
    const requestPrices = async () => {
      if (boardQuantity === null)
        throw new Error("Enter a whole board quantity between 1 and 100000.");
      const counts = [boardQuantity];
      const pending = new Set(counts);
      const receive = async (response: Awaited<ReturnType<typeof api>>) => {
        if (attempt !== quoteAttempt.current && attempt !== cancelledAttempt.current) return false;
        if (response.quote) {
          for (const quote of response.quote.quotes) pending.delete(quote.quantity);
          current = mergeCircuithubResults({
            previous: current,
            incoming: response.quote,
            requestedQuantities: counts,
            pendingQuantities: [...pending],
          });
          setResult({ quote: current, ...snapshot });
          setProjectId(String(current.projectId));
          setLocalStorageItem(WORKSPACE_KEY, workspace.trim(), Schema.String);
          const saved = await persistQuote({
            version: 1,
            id: randomUUID(),
            savedAt: new Date().toISOString(),
            sourceFile: snapshot.sourceFile ?? sourceFile,
            sourceHash: snapshot.sourceHash ?? null,
            workspace: workspace.trim(),
            projectTitle,
            exportClassification: classification,
            result: current,
          });
          if (!saved)
            throw new Error(
              "Quote received, but saving failed. Retry saving before refreshing the remaining quantities.",
            );
        }
        if (!response.ok) {
          throw new Error(
            response.error ??
              "CircuitHub could not complete this quote. Refresh the saved revision to continue.",
          );
        }
        return attempt === quoteAttempt.current;
      };
      if (!refresh) {
        const existingProject = projectId.trim() === "" ? null : Number(projectId);
        if (
          existingProject !== null &&
          (!Number.isSafeInteger(existingProject) || existingProject < 1)
        )
          throw new Error("Enter a valid CircuitHub project ID.");
        if (!workspace.trim()) throw new Error("Enter your CircuitHub workspace slug.");
        if (!classification.trim())
          throw new Error("Choose an export classification before uploading this design.");
        const files = await props.files();
        if (attempt !== quoteAttempt.current) return;
        const response = await invoke({
          action: "create",
          prepareOnly: true,
          workspace: workspace.trim(),
          projectName: props.projectName,
          projectTitle: projectTitle.trim(),
          exportClassification: classification.trim(),
          projectId: existingProject,
          quantities: counts,
          files: Object.entries(files).map(([filename, content]) => ({ filename, content })),
        });
        if (!(await receive(response))) return;
      }
      if (!current)
        throw new Error("CircuitHub did not return an uploaded revision. Please try again.");
      for (const quantity of pending) {
        if (attempt !== quoteAttempt.current) return;
        const response = await invoke({
          action: "refresh",
          projectId: current.projectId,
          revisionId: current.revisionId,
          quantities: [quantity],
        });
        if (!(await receive(response))) return;
        if (pending.has(quantity))
          throw new Error(
            `CircuitHub did not return a price for ${quantity} boards. Refresh the remaining quantities.`,
          );
      }
    };
    try {
      await requestPrices();
    } catch (error) {
      if (attempt === quoteAttempt.current || attempt === cancelledAttempt.current)
        setError(error instanceof Error ? error.message : "CircuitHub could not quote this board.");
    }
    if (attempt === quoteAttempt.current || attempt === cancelledAttempt.current) setBusy(false);
  };

  return (
    <section aria-label="CircuitHub manufacturing" className="flex min-w-0 flex-col gap-4">
      {props.history ? (
        <details
          open={historyError !== null || unsavedQuote !== null}
          className="rounded-lg border bg-card p-4"
          aria-label="Saved CircuitHub quotes"
        >
          <summary className="cursor-pointer text-sm font-medium">
            Saved quotes
            {loadingHistory ? " · Loading…" : savedQuotes.length ? ` (${savedQuotes.length})` : ""}
          </summary>
          <div className="mt-3 space-y-3">
            <label className="sr-only" htmlFor={`${id}-history`}>
              Saved quotes
            </label>
            <Select
              value={selectedSavedId}
              disabled={busy || loadingHistory || unsavedQuote !== null}
              items={savedQuotes.map((record) => ({
                value: record.id,
                label: `${record.sourceFile} · ${record.savedAt} · Project ${record.result.projectId} · Revision ${record.result.revisionId} · ${record.result.quotes.map((quote) => quote.quantity).join(", ")} boards`,
              }))}
              onValueChange={(value) => {
                const record = savedQuotes.find((saved) => saved.id === value);
                if (record) restoreQuote(record);
              }}
            >
              <SelectTrigger id={`${id}-history`} aria-label="Saved quotes">
                <SelectValue
                  placeholder={loadingHistory ? "Loading saved quotes…" : "No saved quotes yet"}
                />
              </SelectTrigger>
              <SelectPopup>
                {savedQuotes.map((record) => (
                  <SelectItem key={record.id} value={record.id}>
                    {record.sourceFile} · {record.savedAt} · Project {record.result.projectId} ·
                    Revision {record.result.revisionId} ·{" "}
                    {record.result.quotes.map((quote) => quote.quantity).join(", ")} boards
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">About saved quotes</summary>
              <p className="mt-2">
                Saved with this project in .circuithub-quotes/. Refresh prices for the selected
                revision, or quote a new revision to upload the current design. Account credentials
                are never saved here.
              </p>
            </details>
            {historyError ? (
              <p role="alert" className="text-xs text-destructive">
                {historyError}
              </p>
            ) : null}
            {unsavedQuote ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void persistQuote(unsavedQuote)}
              >
                Retry saving quote
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || loadingHistory}
                onClick={() => setHistoryRefresh((value) => value + 1)}
              >
                Reload saved quotes
              </Button>
            )}
          </div>
        </details>
      ) : null}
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

      <section aria-labelledby={`${id}-account-title`} className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h3 id={`${id}-account-title`} className="text-sm font-medium">
              CircuitHub account
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {account.connected
                ? `Signed in${account.displayName ? ` as ${account.displayName}` : ""}`
                : account.loginPending
                  ? "Waiting for browser authorization"
                  : "Sign in to request live prices"}
            </p>
          </div>
          {!account.connected ? (
            account.loginPending ? (
              <Button variant="outline" size="sm" onClick={() => void accountAction("cancel")}>
                Cancel sign-in
              </Button>
            ) : (
              <Button size="sm" onClick={() => void accountAction("login")}>
                Sign in to CircuitHub
              </Button>
            )
          ) : null}
        </div>
        {browserMode && account.loginPending && authorizationUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
            <p className="text-xs text-muted-foreground">
              Approve access in your browser to connect automatically.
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
          <>
            {readOnly ? (
              <p className="border-t px-4 py-3 text-xs text-warning-foreground">
                Engineering access is required to request quotes. See Account details to reconnect.
              </p>
            ) : null}
            <details className="border-t p-4 text-xs">
              <summary className="cursor-pointer font-medium">Account details</summary>
              <div className="mt-3 space-y-3 text-muted-foreground">
                <p>
                  {readOnly
                    ? "Read-only access · Engineering access is needed for quotes"
                    : "Engineering access · Quotes only; no orders are placed"}
                </p>
                <a
                  href="https://app.circuithub.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-primary hover:underline"
                >
                  Open CircuitHub dashboard
                  <ExternalLinkIcon aria-hidden className="size-3" />
                </a>
                {!account.persistent ? (
                  <p>
                    {browserMode
                      ? "Connected for this workspace session. Sign in again if the workspace restarts."
                      : "Your OS keychain is unavailable. This connection lasts until you close the app."}
                  </p>
                ) : null}
                {readOnly ? (
                  <p>
                    Enable Engineering access under CircuitHub Settings → Connected apps, then
                    reconnect to request quotes.
                  </p>
                ) : null}
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || account.progress !== null}
                    onClick={() => void accountAction("logout")}
                  >
                    Disconnect
                  </Button>
                </div>
              </div>
            </details>
          </>
        ) : null}
      </section>

      {account.connected ? (
        <section aria-labelledby={`${id}-settings-title`} className="rounded-lg border bg-card">
          <div className="border-b px-4 py-3">
            <div>
              <h3 id={`${id}-settings-title`} className="font-medium text-sm">
                Quote setup
              </h3>
            </div>
          </div>
          <div className="flex flex-col gap-4 p-4">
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
                  <div className="flex flex-col gap-2">
                    <label htmlFor={`${id}-quantity`}>Board quantity</label>
                    <Select
                      value={usingCustomQuantity ? "custom" : quantity}
                      items={QUANTITY_OPTIONS}
                      disabled={busy}
                      onValueChange={(value) => {
                        if (value === null) return;
                        setUsingCustomQuantity(value === "custom");
                        if (value !== "custom") setQuantity(value);
                      }}
                    >
                      <SelectTrigger id={`${id}-quantity`} aria-label="Board quantity">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {QUANTITY_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    {usingCustomQuantity ? (
                      <>
                        <label htmlFor={`${id}-custom-quantity`}>Custom board quantity</label>
                        <Input
                          id={`${id}-custom-quantity`}
                          type="number"
                          min={1}
                          max={100000}
                          step={1}
                          required
                          value={quantity}
                          onChange={(event) => setQuantity(event.target.value)}
                          disabled={busy}
                        />
                      </>
                    ) : null}
                  </div>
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
                    <label htmlFor={`${id}-classification`}>
                      Export classification <span aria-hidden>*</span>
                    </label>
                    <Select
                      value={classificationChoice || null}
                      required
                      items={CLASSIFICATIONS}
                      disabled={busy}
                      onValueChange={(value) => {
                        if (value !== null) setClassificationChoice(value);
                      }}
                    >
                      <SelectTrigger
                        id={`${id}-classification`}
                        aria-label="Export classification"
                        aria-required="true"
                      >
                        <SelectValue placeholder="Choose a classification" />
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
                          required
                          disabled={busy}
                        />
                      </>
                    ) : null}
                  </div>
                </div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Uploads the KiCad design to your workspace. No order is placed.
                </p>
                {!props.ready ? (
                  <p className="text-muted-foreground text-xs">
                    Complete the build and resolve errors to request a quote.
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    disabled={
                      busy ||
                      loadingHistory ||
                      unsavedQuote !== null ||
                      account.progress !== null ||
                      !props.ready ||
                      loadingWorkspaces ||
                      !workspaces.some((choice) => choice.slug === workspace) ||
                      readOnly ||
                      boardQuantity === null ||
                      !classification.trim()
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
                      disabled={
                        busy ||
                        loadingHistory ||
                        unsavedQuote !== null ||
                        account.progress !== null ||
                        boardQuantity === null ||
                        readOnly
                      }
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
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void accountAction("cancel")}
                      >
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
      ) : null}
      {error ? (
        <Alert variant="error">
          <AlertTitle>CircuitHub needs attention</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {result ? (
        <section
          aria-labelledby={`${id}-results-title`}
          className="min-w-0 overflow-hidden rounded-lg border bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
            <div className="flex items-center gap-3">
              <div>
                <h3 id={`${id}-results-title`} className="font-medium text-sm">
                  Manufacturing quotes
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {result
                    ? `Project ${result.quote.projectId} · revision ${result.quote.revisionId}`
                    : "Manufacturing quotes"}
                </p>
              </div>
            </div>
            {result ? (
              <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
                {result.quote.camReady ? "Board checks complete" : "Board checks pending"}
              </span>
            ) : null}
          </div>
          {result?.quote.pendingQuantities?.length ? (
            <p role="status" className="border-b bg-warning/10 px-5 py-3 text-xs">
              Saved revision {result.quote.revisionId}. Prices still needed for{" "}
              {result.quote.pendingQuantities.join(", ")} boards. Select a pending quantity and use
              Refresh prices to continue without uploading again.
            </p>
          ) : null}
          {stale ? (
            <div
              role="status"
              className="border-b bg-warning/10 px-5 py-3 text-xs text-warning-foreground"
            >
              Design changed. Quote a new revision for current prices.
            </div>
          ) : null}
          {result &&
          ((result.quote.quotes.length === 0 && !result.quote.camReady) ||
            result.quote.quotes.some(
              (quote) =>
                quote.status !== "manual_quote_required" &&
                !isCircuithubPriceReady(result.quote.camReady, quote.status),
            )) ? (
            <p
              role="status"
              className="border-b bg-muted/30 px-5 py-3 text-xs text-muted-foreground"
            >
              Preliminary prices: checks and pricing are still pending. Refresh prices to check
              again.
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
                    Dispatch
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
                          {quote.quantity} {quote.quantity === 1 ? "board" : "boards"}
                        </th>
                        <td colSpan={6} className="px-4 py-4 text-xs text-muted-foreground">
                          {quote.status === "manual_quote_required" ? (
                            <div className="space-y-2">
                              <p className="font-medium text-foreground">Manual quote required</p>
                              <p>Contact CircuitHub for manual review.</p>
                              <details>
                                <summary className="cursor-pointer">About manual review</summary>
                                <p className="mt-2">
                                  Requesting this quote again will not resolve the review.
                                </p>
                              </details>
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
                        const state = effectiveQuoteState(quote, now);
                        return (
                          <tr key={`${quote.id}:${offer.id}`} className="hover:bg-muted/20">
                            <th
                              scope="row"
                              className="whitespace-nowrap px-5 py-4 font-medium tabular-nums"
                            >
                              {quote.quantity} {quote.quantity === 1 ? "board" : "boards"}
                            </th>
                            <td className="px-4 py-4">
                              <div className="font-medium">{offer.service}</div>
                              {offer.fabricationCountry !== undefined ? (
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {quoteOrigin(offer.fabricationCountry)}
                                </div>
                              ) : null}
                              {offer.assemblyLine ? (
                                <div className="text-xs text-muted-foreground">
                                  {offer.assemblyLine}
                                </div>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums">
                              {offer.unitPrice
                                ? quotePrice(offer.unitPrice, quote.currency)
                                : "Not available"}
                            </td>
                            <td className="whitespace-nowrap px-4 py-4 text-right font-semibold tabular-nums">
                              {quotePrice(offer.total, quote.currency)}
                            </td>
                            <td className="whitespace-nowrap px-4 py-4 text-xs text-muted-foreground">
                              {quoteShipDates(offer)}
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
                                {state != null && state !== "current"
                                  ? `Quote ${state}`
                                  : ready
                                    ? "Prices ready"
                                    : "Preliminary"}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-5 py-4 text-right">
                              {safeCircuithubLink(offer.checkoutUrl) &&
                              quote.orderable &&
                              ready &&
                              (state == null || state === "current") ? (
                                <a
                                  href={safeCircuithubLink(offer.checkoutUrl) ?? undefined}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                                >
                                  Review in CircuitHub
                                  <ExternalLinkIcon aria-hidden className="size-3" />
                                </a>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {state != null && state !== "current"
                                    ? `Quote ${state}`
                                    : !ready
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
                    <td colSpan={7} className="px-4 py-6 text-center">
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
                          : "Choose your workspace and quantity, then request a quote to compare manufacturing options."}
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {result?.quote.quotes.map((quote) => (
            <CircuithubQuoteDetails key={quote.id} quote={quote} now={now} />
          ))}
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
                    {quote.quantity} {quote.quantity === 1 ? "board" : "boards"} · Cannot order yet:{" "}
                    {quote.blockers.join(", ")}
                  </p>
                ))}
            </div>
          ) : null}
          <details className="border-t px-4 py-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer">Shipping &amp; tax excluded</summary>
            <p className="mt-2">
              Manufacturing totals exclude shipping and tax. Ship dates are dispatch dates, not
              delivery dates. Review final availability and pricing in CircuitHub before ordering.
            </p>
          </details>
        </section>
      ) : null}
    </section>
  );
}
