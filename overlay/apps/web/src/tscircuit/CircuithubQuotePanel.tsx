import { m } from "~/i18n/messages";
import { msg, useMessages, T } from "gt-react";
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
  parseCircuithubQuantities,
  mergeCircuithubResults,
  quotePrice,
  effectiveQuoteState,
  safeCircuithubLink,
} from "./circuithubQuote";

const CLASSIFICATIONS = [
  { value: "EAR99", label: "EAR99" },
  { value: "NotExportControlled", label: msg("Not export controlled") },
  { value: "other", label: msg("Other classification (ECCN)") },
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
  const resolveMessage = useMessages();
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
    setQuantities(
      (record.result.pendingQuantities?.length
        ? record.result.pendingQuantities
        : (record.result.requestedQuantities ?? record.result.quotes.map((quote) => quote.quantity))
      ).join(","),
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
          setHistoryError(
            error instanceof Error ? error.message : m(msg("Could not load saved quotes.")),
          );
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
          : m(msg("Quote received, but saving to the project failed.")),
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
            m(
              msg(
                "Could not access CircuitHub account settings. Check your workspace connection and account-management permissions.",
              ),
            ),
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
          setWorkspaceError(response.error ?? m(msg("Could not load your CircuitHub workspaces.")));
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
            error instanceof Error
              ? error.message
              : m(msg("Could not load your CircuitHub workspaces.")),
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
          resolveMessage(
            msg("A project with this name already exists in this workspace. Choose another name."),
          ),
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
      setError(
        error instanceof Error ? error.message : resolveMessage(msg("CircuitHub sign-in failed.")),
      );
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
      const counts = parseCircuithubQuantities(quantities);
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
          if (current?.pendingQuantities?.length)
            setQuantities(current.pendingQuantities.join(","));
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
        if (existingProject === null && !classification.trim())
          throw new Error(
            "Enter the board's export classification, or use an existing CircuitHub project.",
          );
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
        setError(
          error instanceof Error
            ? error.message
            : resolveMessage(msg("CircuitHub could not quote this board.")),
        );
    }
    if (attempt === quoteAttempt.current || attempt === cancelledAttempt.current) setBusy(false);
  };

  return (
    <section
      aria-label={resolveMessage(msg("CircuitHub manufacturing"))}
      className="flex min-w-0 flex-col gap-6"
    >
      {props.history ? (
        <section
          className="space-y-3 rounded-xl border bg-card p-5"
          aria-label={resolveMessage(msg("Saved CircuitHub quotes"))}
        >
          <label className="block text-sm font-medium" htmlFor={`${id}-history`}>
            <T>Saved quotes</T>
          </label>
          <Select
            value={selectedSavedId}
            disabled={busy || loadingHistory || unsavedQuote !== null}
            items={savedQuotes.map((record) => ({
              value: record.id,
              label: resolveMessage(
                msg`${{ value0: String(record.sourceFile) }} · ${{ value1: String(record.sourceFile) }} · {record.savedAt} · Project ${{ value2: String(record.result.projectId) }} · Revision ${{ value3: String(record.result.revisionId) }} · ${{ value4: String(record.result.quotes.map((quote) => quote.quantity).join(", ")) }} boards`,
              ),
            }))}
            onValueChange={(value) => {
              const record = savedQuotes.find((saved) => saved.id === value);
              if (record) restoreQuote(record);
            }}
          >
            <SelectTrigger id={`${id}-history`} aria-label={resolveMessage(msg("Saved quotes"))}>
              <SelectValue
                placeholder={
                  loadingHistory
                    ? resolveMessage(msg("Loading saved quotes…"))
                    : resolveMessage(msg("No saved quotes yet"))
                }
              />
            </SelectTrigger>
            <SelectPopup>
              {savedQuotes.map((record) => (
                <SelectItem key={record.id} value={record.id}>
                  {record.sourceFile} · {record.savedAt}
                  <T> · Project </T>
                  {record.result.projectId}
                  <T> · Revision </T>
                  {record.result.revisionId} ·{" "}
                  {record.result.quotes.map((quote) => quote.quantity).join(", ")} boards
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <p className="text-xs text-muted-foreground">
            <T>
              Saved with this project in .circuithub-quotes/. Refresh prices for the selected
              revision, or quote a new revision to upload the current design. Account credentials
              are never saved here.
            </T>
          </p>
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
              <T>Retry saving quote</T>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || loadingHistory}
              onClick={() => setHistoryRefresh((value) => value + 1)}
            >
              <T>Reload saved quotes</T>
            </Button>
          )}
        </section>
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
              <DialogTitle>
                <T>Name your CircuitHub project</T>
              </DialogTitle>
              <DialogDescription>
                <T>Choose a name that is unique in this CircuitHub workspace.</T>
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2 px-6 py-3">
              <label htmlFor={`${id}-project-title`}>
                <T>CircuitHub project name</T>
              </label>
              <Input
                id={`${id}-project-title`}
                value={projectTitle}
                maxLength={100}
                placeholder={resolveMessage(msg("For example, Motor controller v2"))}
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
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={!projectTitle.trim() || busy || !props.ready}>
                <T>Create project and get quote</T>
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
                <T>CircuitHub account</T>
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {account.connected
                  ? resolveMessage(
                      msg`Signed in${{ value0: String(account.displayName ? ` as ${account.displayName}` : "") }}`,
                    )
                  : account.loginPending
                    ? resolveMessage(msg("Waiting for authorization in your browser"))
                    : resolveMessage(msg("Connect your account to get manufacturing quotes"))}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {account.connected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/20 bg-success/10 px-2.5 py-1 text-xs text-success-foreground">
                <CheckCircle2Icon aria-hidden className="size-3" />
                <T>Connected</T>
              </span>
            ) : null}
            {account.connected ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || account.progress !== null}
                onClick={() => void accountAction("logout")}
              >
                <T>Disconnect</T>
              </Button>
            ) : account.loginPending ? (
              <Button variant="outline" size="sm" onClick={() => void accountAction("cancel")}>
                <T>Cancel sign-in</T>
              </Button>
            ) : (
              <Button size="sm" onClick={() => void accountAction("login")}>
                <T>Sign in to CircuitHub</T>
              </Button>
            )}
          </div>
        </div>
        {browserMode && account.loginPending && authorizationUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/20 px-5 py-4">
            <p className="max-w-md text-xs text-muted-foreground">
              <T>
                Approve access in your browser. This tab connects automatically when authorization
                is complete.
              </T>
            </p>
            <a
              href={authorizationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
            >
              <T>Authorize CircuitHub</T>
              <ExternalLinkIcon aria-hidden className="size-3.5" />
            </a>
          </div>
        ) : null}
        {account.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground">
            <span>
              {readOnly
                ? resolveMessage(msg("Read-only access · Engineering access is needed for quotes"))
                : resolveMessage(msg("Engineering access · Quotes only; no orders are placed"))}
            </span>
            <a
              href="https://app.circuithub.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-foreground"
            >
              <T>Open CircuitHub dashboard</T>
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
            {!account.persistent ? (
              <p className="w-full text-xs">
                {browserMode
                  ? resolveMessage(
                      msg(
                        "Connected for this workspace session. Sign in again if the workspace restarts.",
                      ),
                    )
                  : resolveMessage(
                      msg(
                        "Your OS keychain is unavailable. This connection lasts until you close the app.",
                      ),
                    )}
              </p>
            ) : null}
            {readOnly ? (
              <p className="w-full">
                <T>
                  Enable Engineering access under CircuitHub Settings → Connected apps, then
                  reconnect to request quotes.
                </T>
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
              <T>Quote details</T>
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              <T>Choose where to upload your board and compare production quantities.</T>
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-5 p-5">
          {account.connected ? (
            <>
              {" "}
              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <label htmlFor={`${id}-workspace`}>
                    <T>Workspace</T>
                  </label>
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
                    <SelectTrigger
                      id={`${id}-workspace`}
                      aria-label={resolveMessage(msg("Workspace"))}
                    >
                      <SelectValue
                        placeholder={
                          loadingWorkspaces
                            ? resolveMessage(msg("Loading workspaces…"))
                            : workspaceError
                              ? resolveMessage(msg("Couldn't load workspaces"))
                              : workspaces.length === 0
                                ? resolveMessage(msg("No workspaces available"))
                                : resolveMessage(msg("Choose a workspace"))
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
                    {workspaceError
                      ? resolveMessage(msg("Retry loading workspaces"))
                      : resolveMessage(msg("Refresh workspaces"))}
                  </Button>
                  {workspaceError ? (
                    <p role="alert" className="text-xs">
                      {workspaceError}
                    </p>
                  ) : !loadingWorkspaces && workspaces.length === 0 ? (
                    <p className="text-muted-foreground text-xs">
                      <T>Create or join a workspace in CircuitHub, then refresh this list.</T>
                    </p>
                  ) : null}
                </div>
                <label className="flex flex-col gap-2" htmlFor={`${id}-quantities`}>
                  <T>Board quantities</T>
                  <Input
                    id={`${id}-quantities`}
                    value={quantities}
                    onChange={(event) => setQuantities(event.target.value)}
                    placeholder="1,5,10"
                    disabled={busy}
                  />
                </label>
                <label className="flex flex-col gap-2" htmlFor={`${id}-project`}>
                  <T>Existing project ID (optional)</T>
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
                    <T>Export classification</T>
                  </label>
                  <Select
                    value={classificationChoice}
                    items={CLASSIFICATIONS.map((choice) => ({
                      ...choice,
                      label: resolveMessage(choice.label),
                    }))}
                    disabled={busy}
                    onValueChange={(value) => {
                      if (value !== null) setClassificationChoice(value);
                    }}
                  >
                    <SelectTrigger
                      id={`${id}-classification`}
                      aria-label={resolveMessage(msg("Export classification"))}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {CLASSIFICATIONS.map((choice) => (
                        <SelectItem key={choice.value} value={choice.value}>
                          {resolveMessage(choice.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {classificationChoice === "other" ? (
                    <>
                      <label htmlFor={`${id}-custom-classification`}>
                        <T>Custom export classification</T>
                      </label>
                      <Input
                        id={`${id}-custom-classification`}
                        value={customClassification}
                        onChange={(event) => setCustomClassification(event.target.value)}
                        placeholder={resolveMessage(msg("ECCN, for example 3A001"))}
                        disabled={busy}
                      />
                    </>
                  ) : null}
                </div>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                <T>
                  Your complete KiCad design is uploaded to the selected workspace. Requesting a
                  quote does not place an order.
                </T>
              </p>
              {!props.ready ? (
                <p className="text-muted-foreground text-xs">
                  <T>
                    Wait for the board to finish building and resolve its errors before requesting a
                    quote.
                  </T>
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
                    (!projectId.trim() && !classification.trim())
                  }
                  onClick={() => {
                    if (!projectId.trim()) {
                      setNameError(null);
                      setNamingProject(true);
                    } else void getQuote(false);
                  }}
                >
                  {projectId
                    ? resolveMessage(msg("Quote new revision"))
                    : resolveMessage(msg("Get quote"))}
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
                      readOnly
                    }
                    onClick={() => void getQuote(true)}
                  >
                    <T>Refresh prices</T>
                  </Button>
                ) : null}
                {busy || account.progress !== null ? (
                  <>
                    <Spinner className="size-4" />
                    <span className="text-muted-foreground text-xs">
                      {account.progress ?? resolveMessage(msg("Preparing quote"))}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => void accountAction("cancel")}>
                      <T>Cancel</T>
                    </Button>
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <p className="py-3 text-sm text-muted-foreground">
              <T>Sign in to select a workspace and prepare your quote.</T>
            </p>
          )}
        </div>
      </section>
      {error ? (
        <Alert variant="error">
          <AlertTitle>
            <T>CircuitHub needs attention</T>
          </AlertTitle>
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
                <T>Manufacturing quotes</T>
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {result
                  ? resolveMessage(
                      msg`Project ${{ value0: String(result.quote.projectId) }} · revision ${{ value1: String(result.quote.revisionId) }}`,
                    )
                  : resolveMessage(msg("Compare pricing, production services, and ship dates"))}
              </p>
            </div>
          </div>
          {result ? (
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              {result.quote.camReady
                ? resolveMessage(msg("Board checks complete"))
                : resolveMessage(msg("Board checks pending"))}
            </span>
          ) : null}
        </div>
        {result?.quote.pendingQuantities?.length ? (
          <p role="status" className="border-b bg-warning/10 px-5 py-3 text-xs">
            <T>Saved revision </T>
            {result.quote.revisionId}
            <T>. Prices still needed for</T> {result.quote.pendingQuantities.join(", ")}
            <T>
              {" "}
              boards. Set these quantities and use Refresh prices to continue without uploading
              again.
            </T>
          </p>
        ) : null}
        {stale ? (
          <div
            role="status"
            className="border-b bg-warning/10 px-5 py-3 text-xs text-warning-foreground"
          >
            <T>
              Quote is for an earlier version of this board. Quote a new revision to include your
              latest changes.
            </T>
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
            <T>
              Preliminary prices: CircuitHub has not confirmed completed checks and pricing for all
              quotes. Prices may change. Refresh for updated prices.
            </T>
          </p>
        ) : null}
        <div
          className="overflow-x-auto"
          role="region"
          aria-label={resolveMessage(msg("Manufacturing quote comparison"))}
          tabIndex={0}
        >
          <table className="w-full min-w-[720px] text-left text-sm">
            <caption className="sr-only">
              <T>CircuitHub manufacturing quotes by quantity and service</T>
            </caption>
            <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">
                  <T>Quantity</T>
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  <T>Service</T>
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  <T>Unit price</T>
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium">
                  <T>Total</T>
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  <T>Ships</T>
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  <T>Status</T>
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  <span className="sr-only">
                    <T>Review quote</T>
                  </span>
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
                            <p className="font-medium text-foreground">
                              <T>Manual quote required</T>
                            </p>
                            <p>
                              <T>
                                Contact CircuitHub for manual review. Requesting this quote again
                                will not resolve the review.
                              </T>
                            </p>
                            {(quote.manualQuoteReasons ?? []).map((reason) => (
                              <p key={reason.code}>{reason.message || reason.code}</p>
                            ))}
                          </div>
                        ) : (
                          <>
                            <T>No offers available yet · </T>
                            {quote.status || resolveMessage(msg("Pending"))}
                            <T>. Refresh after CircuitHub finishes processing.</T>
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
                            {quote.quantity} boards
                          </th>
                          <td className="px-4 py-4">
                            <div className="font-medium">{offer.service}</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {quoteOrigin(offer.fabricationCountry, resolveMessage)}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {offer.assemblyLine ??
                                resolveMessage(msg("Assembly line not provided"))}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums">
                            {offer.unitPrice
                              ? quotePrice(offer.unitPrice, quote.currency)
                              : resolveMessage(msg("Not available"))}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 text-right font-semibold tabular-nums">
                            {quotePrice(offer.total, quote.currency)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-4 text-xs text-muted-foreground">
                            {quoteShipDates(offer, resolveMessage)}
                          </td>
                          <td className="px-4 py-4">
                            <span
                              aria-label={resolveMessage(
                                msg`Quote status: ${{ value0: String(quote.status || "unknown") }}`,
                              )}
                              className={cn(
                                "inline-flex whitespace-nowrap rounded-full px-2 py-1 text-xs",
                                ready
                                  ? "bg-success/10 text-success-foreground"
                                  : "bg-warning/10 text-warning-foreground",
                              )}
                            >
                              {state != null && state !== "current"
                                ? resolveMessage(msg`Quote ${{ state: String(state) }}`)
                                : ready
                                  ? resolveMessage(msg("Prices ready"))
                                  : resolveMessage(msg("Preliminary"))}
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
                                <T>Review in CircuitHub</T>
                                <ExternalLinkIcon aria-hidden className="size-3" />
                              </a>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {state != null && state !== "current"
                                  ? resolveMessage(msg`Quote ${{ state: String(state) }}`)
                                  : !ready
                                    ? resolveMessage(msg("Awaiting checks"))
                                    : !quote.orderable
                                      ? resolveMessage(msg("Not orderable"))
                                      : resolveMessage(msg("No review link"))}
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
                        ? resolveMessage(msg("Preparing your manufacturing quote"))
                        : result
                          ? resolveMessage(msg("Your board is being processed"))
                          : resolveMessage(msg("Your quotes will appear here"))}
                    </p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
                      {result
                        ? resolveMessage(
                            msg("Refresh prices after CircuitHub finishes checking the design."),
                          )
                        : resolveMessage(
                            msg(
                              "Choose your workspace and quantities, then request a quote to compare manufacturing options.",
                            ),
                          )}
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
            <h4 className="font-medium">
              <T>Design needs attention</T>
            </h4>
            {result.quote.unresolvedParts.length > 0 ? (
              <p>
                <T>Parts needing attention: </T>
                {result.quote.unresolvedParts.join(", ")}
              </p>
            ) : null}
            {result.quote.quotes
              .filter((quote) => quote.blockers.length > 0)
              .map((quote) => (
                <p key={quote.id}>
                  {quote.quantity}
                  <T> boards · Cannot order yet: </T>
                  {quote.blockers.join(", ")}
                </p>
              ))}
          </div>
        ) : null}
        <p className="border-t px-5 py-3 text-xs text-muted-foreground">
          <T>
            Manufacturing totals exclude shipping and tax. Ship dates are dispatch dates, not
            delivery dates. Review final availability and pricing in CircuitHub before ordering.
          </T>
        </p>
      </section>
    </section>
  );
}
