import { msg, T, useMessages } from "gt-react";
import { CircuithubQuotePanel } from "./CircuithubQuotePanel";
import {
  CircuithubEstimateDetails,
  CircuithubEstimatePrice,
  CircuithubEstimateSummary,
  CircuithubGridProtoSummary,
} from "./CircuithubEstimateDetails";
import { readCircuithubEstimate } from "./circuithubEstimate";
import { useOrderEstimate, type EstimateOutcome } from "./useOrderEstimate";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { Fragment, useId, useReducer, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { projectQuoteHistory } from "./projectQuoteHistory";
import type { QuoteHistoryStore } from "./quoteHistory";
import { expectedBuild, sourceFilesystemHash } from "./builtCircuit";
import { useTimelineStore } from "./timelineBuilds";
import { Cover, Notice, useBuiltCircuit } from "./CircuitPanel";
import { circuitTabFile, isCircuitJsonPath } from "./circuitSurface";
import {
  circuitPanelReducer,
  countErrors,
  type ElementCounts,
  initialCircuitPanelState,
  viewStateForFile,
} from "./circuitViews";
import {
  describeEstimateOrder,
  formatEstimateTotal,
  formatUsd,
  type JlcpcbEstimate,
  readJlcpcbEstimate,
} from "./jlcpcbEstimate";
import {
  countBuildElements,
  ORDER_FILES,
  orderFileName,
  orderFileNeedsMet,
  orderProjectName,
  packOrderFiles,
  readOrderFiles,
  saveBlob,
} from "./orderFiles";
import { setOrderFile, openCircuithubPane, openCircuithubEstimatePane } from "./orderActions";
import { circuitFileCandidates, pickFileToOrder } from "./projectFsMap";
import { useProjectFiles } from "./useProjectFiles";
import { useRunFrameController } from "./useRunFrameController";

type OrderFile = (typeof ORDER_FILES)[number];

/** The viewer tab behind the page. It is never seen; this one also fetches the BOM converter. */
const RENDERED_TAB = "bom";

const FILES_TIMEOUT_MS = 120_000;

const WHY_UNAVAILABLE: Readonly<Record<OrderFile["needs"], string>> = {
  board: "Not available: this file has no <board>.",
  parts: "Not available: no parts are placed on the board.",
};

/** A row of a list: the whole row is the control. */
const ROW_CLASS_NAME =
  "flex w-full cursor-pointer items-center gap-3 px-3.5 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:bg-accent/50 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 aria-disabled:hover:bg-transparent";

const MANUFACTURERS = [
  {
    name: "JLCPCB",
    priced: true,
    site: "jlcpcb.com",
    url: "https://cart.jlcpcb.com/quote",
    takes:
      "Takes the Gerbers. For assembly, add the bill of materials and the pick and place file.",
  },
  {
    name: "CircuitHub",
    priced: false,
    site: "circuithub.com",
    url: "https://circuithub.com/",
    takes: "Takes the KiCad project, not Gerbers.",
  },
] as const;

export default function OrderPanel(props: {
  readonly mode?: "order" | "circuithub" | "circuithub-estimate";
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  /** The thread whose panel this tab is in: its file choice is kept there, beside the Circuit tab's. */
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const resolveMessage = useMessages();
  const { environmentId, cwd, visible, workspaceMutationId } = props;
  const mode = props.mode ?? "order";
  const quoteHistory = cwd ? projectQuoteHistory(environmentId, cwd) : undefined;
  const { threadRef } = props;
  const chosenFile = useRightPanelStore((state) => {
    const surface = selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces.find(
      (surface) => surface.kind === mode,
    );
    return surface?.kind === "order" ||
      surface?.kind === "circuithub" ||
      surface?.kind === "circuithub-estimate"
      ? (surface.relativePath ?? null)
      : null;
  });
  const openCircuitFile = useRightPanelStore((state) =>
    circuitTabFile(selectThreadRightPanelState(state.byThreadKey, threadRef)),
  );
  const [choosing, setChoosing] = useState(false);
  const [viewerAttempt, setViewerAttempt] = useState(0);
  const projectState = useProjectFiles({ environmentId, cwd, visible, workspaceMutationId });
  const project = projectState.status === "ready" ? projectState.project : null;
  const candidates = project === null ? [] : circuitFileCandidates(project.fsMap);
  const entryFile =
    project === null
      ? null
      : pickFileToOrder({
          fsMap: project.fsMap,
          chosen: chosenFile,
          circuitTabFile: openCircuitFile,
        });

  // A build of the sources as they are now is ordered as it is, without running them again.
  // A completed preview of these exact inputs can also supply exports and estimates.
  const scope = JSON.stringify([environmentId, cwd, entryFile]);
  const explicitResult = entryFile !== null && isCircuitJsonPath(entryFile);
  const inputHash =
    project && entryFile && !explicitResult ? sourceFilesystemHash(project.fsMap) : null;
  const previewText = useTimelineStore(
    (state) =>
      state.builds.findLast((build) => build.scope === scope && build.sourceHash === inputHash)
        ?.text ?? null,
  );
  const build = explicitResult
    ? { path: entryFile, sourceHash: null }
    : entryFile && project?.hashedFiles
      ? expectedBuild(entryFile, project.hashedFiles)
      : null;
  const built = useBuiltCircuit({
    environmentId,
    cwd,
    visible,
    workspaceMutationId,
    build,
  });

  if (!cwd || project === null || (candidates.length === 0 && entryFile === null)) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col bg-background" data-order-panel>
        <Cover>
          {!cwd ? (
            <Notice
              title={resolveMessage(msg("No project folder"))}
              description={resolveMessage(msg("Open a project to order its board."))}
            />
          ) : projectState.status === "failed" ? (
            <Notice
              title={resolveMessage(msg("Couldn't read the project"))}
              description={resolveMessage(
                msg("The project's files could not be read from this environment."),
              )}
            />
          ) : project === null ? (
            <Notice title={resolveMessage(msg("Reading project files"))} busy />
          ) : (
            <Notice
              title={resolveMessage(msg("No circuit yet"))}
              description={resolveMessage(
                msg(
                  "This project has no .tsx files. Ask the agent for a circuit, then order it here.",
                ),
              )}
            />
          )}
        </Cover>
      </div>
    );
  }
  if (entryFile === null || choosing) {
    return (
      <OrderFileChooser
        candidates={candidates}
        current={entryFile}
        onPick={(relativePath) => {
          setOrderFile(threadRef, relativePath, mode);
          setChoosing(false);
        }}
        onCancel={entryFile === null ? null : () => setChoosing(false)}
      />
    );
  }
  // A saved result is the design itself. Never substitute a timeline preview or run source.
  const buildText =
    built.status === "current"
      ? (built.files.fsMap[built.files.mainComponentPath] ?? null)
      : explicitResult
        ? null
        : previewText;
  if (
    explicitResult &&
    built.status !== "checking" &&
    (buildText === null || countBuildElements(buildText) === null)
  ) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col bg-background" data-order-panel>
        <Cover>
          <Notice
            title={resolveMessage(msg("Couldn't read the selected Circuit JSON"))}
            description={entryFile}
            action={
              candidates.length > 0 ? (
                <Button size="sm" variant="outline" onClick={() => setChoosing(true)}>
                  <T>Choose another circuit</T>
                </Button>
              ) : null
            }
          />
        </Cover>
      </div>
    );
  }
  return (
    <OrderPage
      mode={mode}
      quoteHistory={quoteHistory}
      sourceHash={build?.sourceHash ?? null}
      visible={visible}
      onOpenCircuithub={() => openCircuithubPane(threadRef, entryFile)}
      onOpenCircuithubEstimate={() => openCircuithubEstimatePane(threadRef, entryFile)}
      key={viewerAttempt}
      fsMap={project.fsMap}
      lookingForBuild={built.status === "checking"}
      buildText={buildText}
      entryFile={entryFile}
      projectName={orderProjectName(entryFile, cwd)}
      truncated={project.truncated}
      onChangeFile={candidates.some((path) => path !== entryFile) ? () => setChoosing(true) : null}
      onRetry={() => setViewerAttempt((attempt) => attempt + 1)}
    />
  );
}

const directoryOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const fileNameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Asks which circuit to order, when the project has several and none is on screen to go by. */
function OrderFileChooser(props: {
  readonly candidates: ReadonlyArray<string>;
  /** The file being ordered now, when this is a change of mind. */
  readonly current: string | null;
  readonly onPick: (relativePath: string) => void;
  readonly onCancel: (() => void) | null;
}) {
  const resolveMessage = useMessages();
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-order-panel>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-4 px-5 py-6">
          <header className="flex items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <h2 className="font-semibold text-lg">
                <T>Which circuit do you want to order?</T>
              </h2>
              <p className="text-muted-foreground text-sm">
                <T>Pick the file with the board to have made.</T>
              </p>
            </div>
            {props.onCancel === null ? null : (
              <Button size="sm" variant="outline" onClick={props.onCancel}>
                <T>Cancel</T>
              </Button>
            )}
          </header>
          <ul className="divide-y overflow-hidden rounded-xl border">
            {props.candidates.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-baseline gap-2 px-3.5 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:bg-accent/50"
                  onClick={() => props.onPick(path)}
                >
                  <span className="shrink-0 font-medium text-sm">{fileNameOf(path)}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs">
                    {directoryOf(path)}
                  </span>
                  {path === props.current ? (
                    <CheckIcon
                      aria-label={resolveMessage(msg("Being ordered now"))}
                      className="size-3.5 self-center"
                    />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

/** What stands between the design and its files, if anything. */
type Readiness =
  | { readonly status: "preparing"; readonly message: string }
  | { readonly status: "viewer_failed" }
  | { readonly status: "run_failed"; readonly message: string }
  | { readonly status: "ready"; readonly counts: ElementCounts };

function OrderPage(props: {
  readonly quoteHistory: QuoteHistoryStore | undefined;
  readonly sourceHash: string | null;
  readonly mode: "order" | "circuithub" | "circuithub-estimate";
  readonly visible: boolean;
  readonly onOpenCircuithub: () => void;
  readonly onOpenCircuithubEstimate: () => void;
  readonly fsMap: Record<string, string>;
  readonly entryFile: string;
  /** True until it is known whether there is a build to order instead of running the file. */
  readonly lookingForBuild: boolean;
  /** The Circuit JSON of a build of the sources as they are now, when there is one. */
  readonly buildText: string | null;
  readonly projectName: string;
  readonly truncated: boolean;
  /** Null when the project has no other circuit to order. */
  readonly onChangeFile: (() => void) | null;
  readonly onRetry: () => void;
}) {
  const resolveMessage = useMessages();
  const { fsMap, entryFile, projectName, buildText } = props;
  const buildCounts = buildText === null ? null : countBuildElements(buildText);
  // A build that cannot be read is not ordered: the sources are run, as with no build.
  const circuitJsonText = buildCounts === null ? null : buildText;
  const [panelState, dispatch] = useReducer(
    circuitPanelReducer,
    RENDERED_TAB,
    initialCircuitPanelState,
  );
  const view = viewStateForFile(panelState, entryFile);
  // The frame makes the files, out of sight behind the page, and runs the sources without a build.
  const { frameRef, frame, status, request } = useRunFrameController({
    fsMap: props.lookingForBuild || buildCounts !== null ? null : fsMap,
    mainComponentPath: entryFile,
    screen: RENDERED_TAB,
    dispatch,
  });
  const [making, setMaking] = useState<OrderFile["kind"] | null>(null);
  const [showingPrice, setShowingPrice] = useState(false);
  const [showingCircuithubEstimate, setShowingCircuithubEstimate] = useState(false);
  const priceDetailsId = useId();
  const circuithubDetailsId = useId();

  const readiness: Readiness =
    status === "failed"
      ? { status: "viewer_failed" }
      : status === "loading"
        ? { status: "preparing", message: resolveMessage(msg("Loading the circuit viewer")) }
        : buildCounts !== null
          ? { status: "ready", counts: buildCounts }
          : props.lookingForBuild
            ? {
                status: "preparing",
                message: resolveMessage(msg`Looking for a build of ${{ entryFile: entryFile }}`),
              }
            : view.running
              ? {
                  status: "preparing",
                  message: resolveMessage(msg`Rendering ${{ entryFile: entryFile }}`),
                }
              : view.executionError !== null
                ? { status: "run_failed", message: view.executionError }
                : view.counts === null
                  ? {
                      status: "preparing",
                      message: resolveMessage(msg`Rendering ${{ entryFile: entryFile }}`),
                    }
                  : { status: "ready", counts: view.counts };
  const needsMet = readiness.status === "ready" ? orderFileNeedsMet(readiness.counts) : null;
  const errorCount = readiness.status === "ready" ? countErrors(readiness.counts) : 0;

  const quotable = needsMet?.has("board") === true;
  const run = view.completedRuns;
  const estimateInput = {
    file: entryFile,
    run,
    circuitJsonText,
    projectName,
    request,
  };
  const outcome = useOrderEstimate({
    ...estimateInput,
    enabled: quotable && props.mode === "order",
    kind: "jlcpcb_quote",
    read: readJlcpcbEstimate,
  });
  const circuithubOutcome = useOrderEstimate({
    ...estimateInput,
    enabled: quotable && props.mode !== "circuithub",
    kind: "circuithub_estimate",
    read: readCircuithubEstimate,
  });

  const download = async (file: OrderFile) => {
    setMaking(file.kind);
    const prepare = async () => {
      const contents = readOrderFiles(
        await request({ kind: file.kind, projectName, circuitJsonText }, FILES_TIMEOUT_MS),
      );
      if (contents === null) throw new Error("The viewer did not return files that can be saved.");
      saveBlob(await packOrderFiles(file, contents), orderFileName(file, projectName));
    };
    try {
      await prepare();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: resolveMessage(msg`Couldn't make the ${{ label: file.label }} file`),
        description: cause instanceof Error ? cause.message : resolveMessage(msg("Try again.")),
      });
    }
    setMaking(null);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background" data-order-panel>
      <iframe
        ref={frameRef}
        src={frame.src}
        sandbox={frame.sandbox}
        title={resolveMessage(msg("Circuit renderer"))}
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none invisible absolute inset-0 size-full border-0"
      />
      <div className="scrollbar-gutter-both relative min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "mx-auto flex w-full flex-col gap-6 px-5 py-6",
            props.mode !== "order" ? "max-w-5xl" : "max-w-2xl",
          )}
        >
          <header className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-semibold text-xl tracking-tight">
                {props.mode === "circuithub"
                  ? resolveMessage(msg("CircuitHub quotes"))
                  : props.mode === "circuithub-estimate"
                    ? resolveMessage(msg("CircuitHub estimate"))
                    : resolveMessage(msg`Order ${{ entryFile: entryFile }}`)}
              </h2>
              {props.mode !== "order" ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  <span className="font-mono text-xs">{entryFile}</span>
                </p>
              ) : null}
            </div>
            {props.onChangeFile === null ? null : (
              <Button size="xs" variant="outline" onClick={props.onChangeFile}>
                <T>Change</T>
              </Button>
            )}
          </header>

          {readiness.status === "preparing" ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm" role="status">
              <Spinner className="size-3.5" />
              {readiness.message}
            </p>
          ) : readiness.status === "viewer_failed" ? (
            <Alert variant="error">
              <AlertTitle>
                <T>The circuit viewer didn't start</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  The files are made by the viewer, which is part of the app. This is a fault in the
                  app and not in your project.
                </T>
              </AlertDescription>
              <AlertAction>
                <Button size="sm" variant="outline" onClick={props.onRetry}>
                  <T>Try again</T>
                </Button>
              </AlertAction>
            </Alert>
          ) : readiness.status === "run_failed" ? (
            <Alert variant="error">
              <AlertTitle>
                <T>This file didn't run, so there is nothing to order yet</T>
              </AlertTitle>
              <AlertDescription>
                <span className="wrap-anywhere line-clamp-3 font-mono text-xs">
                  {readiness.message}
                </span>
              </AlertDescription>
            </Alert>
          ) : errorCount > 0 ? (
            <Alert variant="warning">
              <AlertTitle>
                {errorCount === 1
                  ? resolveMessage(msg("This design has 1 error"))
                  : resolveMessage(msg`This design has ${{ errorCount: errorCount }} errors`)}
              </AlertTitle>
              <AlertDescription>
                <T>
                  The files can still be made. Read the errors in the Circuit tab before you order.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}

          {props.mode === "circuithub-estimate" ? (
            <CircuithubEstimateDetails
              outcome={circuithubOutcome}
              onGetQuote={props.onOpenCircuithub}
            />
          ) : props.mode === "circuithub" ? (
            <CircuithubQuotePanel
              key={`${entryFile}:circuithub`}
              projectName={projectName}
              history={props.quoteHistory}
              sourceFile={entryFile}
              sourceHash={props.sourceHash}
              run={run}
              circuitJsonText={circuitJsonText}
              visible={props.visible}
              ready={quotable && readiness.status === "ready" && errorCount === 0}
              files={async () => {
                const payload = await request(
                  { kind: "circuithub_project", projectName, circuitJsonText },
                  FILES_TIMEOUT_MS,
                );
                const files = readOrderFiles(payload);
                if (!files)
                  throw new Error("The viewer could not prepare the complete CircuitHub project.");
                return files;
              }}
            />
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <ul
                  aria-label={resolveMessage(msg("Files"))}
                  className="divide-y overflow-hidden rounded-xl border"
                >
                  {ORDER_FILES.map((file) => {
                    const unavailable = needsMet !== null && !needsMet.has(file.needs);
                    const blocked = needsMet === null || unavailable || making !== null;
                    return (
                      <li key={file.kind}>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-disabled={blocked}
                                className={ROW_CLASS_NAME}
                                onClick={blocked ? undefined : () => void download(file)}
                              />
                            }
                          >
                            <span className="min-w-0 flex-1 truncate font-medium text-sm">
                              {file.label}
                            </span>
                            {making === file.kind ? (
                              <Spinner className="size-4" />
                            ) : (
                              <DownloadIcon aria-hidden className="size-4 text-muted-foreground" />
                            )}
                          </TooltipTrigger>
                          <TooltipPopup side="bottom" align="start">
                            <span className="block font-mono text-muted-foreground">
                              {orderFileName(file, projectName)}
                            </span>
                            {unavailable ? WHY_UNAVAILABLE[file.needs] : file.description}
                          </TooltipPopup>
                        </Tooltip>
                      </li>
                    );
                  })}
                </ul>
                {props.truncated ? (
                  <p className="text-muted-foreground text-xs">
                    <T>
                      This project is too large to read whole, so some files were left out. Check
                      the design in the Circuit tab first.
                    </T>
                  </p>
                ) : null}
              </div>

              <ul
                aria-label={resolveMessage(msg("Where to order"))}
                className="divide-y overflow-hidden rounded-xl border"
              >
                {MANUFACTURERS.map((manufacturer) =>
                  manufacturer.name === "CircuitHub" ? (
                    <li key={manufacturer.name}>
                      <div className="flex items-center">
                        <button
                          type="button"
                          aria-expanded={quotable ? showingCircuithubEstimate : undefined}
                          aria-controls={quotable ? circuithubDetailsId : undefined}
                          className={cn(ROW_CLASS_NAME, "min-w-0 flex-1 pr-1")}
                          onClick={
                            quotable
                              ? () => setShowingCircuithubEstimate((showing) => !showing)
                              : props.onOpenCircuithub
                          }
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium text-sm">CircuitHub</span>
                            {quotable ? (
                              <span className="block text-xs text-muted-foreground">
                                {circuithubOutcome?.status === "ready"
                                  ? circuithubOutcome.estimate.quantity
                                  : 5}{" "}
                                <T>assembled · Shipping &amp; tax extra</T>
                              </span>
                            ) : null}
                          </span>
                          {quotable ? (
                            <>
                              <CircuithubEstimatePrice outcome={circuithubOutcome} />
                              <ChevronDownIcon
                                aria-hidden
                                className={cn(
                                  "size-4 text-muted-foreground",
                                  showingCircuithubEstimate && "rotate-180",
                                )}
                              />
                            </>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              <T>Get assembly quotes</T>
                            </span>
                          )}
                        </button>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label={resolveMessage(
                                  msg("Get CircuitHub manufacturing quotes"),
                                )}
                                className="flex items-center self-stretch pr-3.5 pl-2.5 text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:bg-accent/50 focus-visible:text-foreground"
                                onClick={props.onOpenCircuithub}
                              />
                            }
                          >
                            <ExternalLinkIcon aria-hidden className="size-4" />
                          </TooltipTrigger>
                          <TooltipPopup>
                            <T>Get live CircuitHub quotes</T>
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                      {quotable ? <CircuithubGridProtoSummary outcome={circuithubOutcome} /> : null}
                      {showingCircuithubEstimate && quotable ? (
                        <div id={circuithubDetailsId} className="border-t px-3.5 py-3 text-xs">
                          <CircuithubEstimateSummary
                            outcome={circuithubOutcome}
                            onViewDetails={props.onOpenCircuithubEstimate}
                          />
                        </div>
                      ) : null}
                    </li>
                  ) : manufacturer.priced && quotable ? (
                    <li key={manufacturer.name}>
                      <div className="flex items-center">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-expanded={showingPrice}
                                aria-controls={priceDetailsId}
                                className={cn(ROW_CLASS_NAME, "min-w-0 flex-1 pr-1")}
                                onClick={() => setShowingPrice((showing) => !showing)}
                              />
                            }
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block font-medium text-sm">{manufacturer.name}</span>
                              <span className="block text-xs text-muted-foreground">
                                {outcome?.status === "ready"
                                  ? describeEstimateOrder(outcome.estimate)
                                  : resolveMessage(msg("5 assembled boards"))}
                                {outcome?.status === "ready" &&
                                outcome.estimate.unpricedDesignators.length > 0
                                  ? resolveMessage(msg(" · Partial estimate"))
                                  : ""}
                              </span>
                            </span>
                            <JlcpcbPrice outcome={outcome} />
                            <ChevronDownIcon
                              aria-hidden
                              className={cn(
                                "size-4 text-muted-foreground",
                                showingPrice && "rotate-180",
                              )}
                            />
                          </TooltipTrigger>
                          {/* Above the row once the details are open, so it never covers them. */}
                          <TooltipPopup side={showingPrice ? "top" : "bottom"} align="start">
                            {manufacturer.takes}
                          </TooltipPopup>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <a
                                href={manufacturer.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={resolveMessage(
                                  msg`Open ${{ site: manufacturer.site }}`,
                                )}
                                className="flex items-center self-stretch pr-3.5 pl-2.5 text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:bg-accent/50 focus-visible:text-foreground"
                              />
                            }
                          >
                            <ExternalLinkIcon aria-hidden className="size-4" />
                          </TooltipTrigger>
                          <TooltipPopup side="bottom" align="end">
                            <span className="font-mono">{manufacturer.site}</span>
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                      {showingPrice ? (
                        <div id={priceDetailsId} className="border-t px-3.5 py-3 text-xs">
                          <JlcpcbPriceDetails outcome={outcome} />
                        </div>
                      ) : null}
                    </li>
                  ) : (
                    <li
                      key={manufacturer.name}
                      className="relative flex items-center gap-3 pr-3.5 hover:bg-accent/50 has-[a:focus-visible]:bg-accent/50"
                    >
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            // The link is stretched over its row, so the whole row opens the site.
                            <a
                              href={manufacturer.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-w-0 flex-1 truncate py-2.5 pl-3.5 font-medium text-sm outline-none after:absolute after:inset-0"
                            />
                          }
                        >
                          {manufacturer.name}
                        </TooltipTrigger>
                        <TooltipPopup side="bottom" align="start">
                          <span className="block font-mono text-muted-foreground">
                            {manufacturer.site}
                          </span>
                          {manufacturer.takes}
                        </TooltipPopup>
                      </Tooltip>
                      <ExternalLinkIcon aria-hidden className="size-4 text-muted-foreground" />
                    </li>
                  ),
                )}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** JLCPCB's estimated batch price, in its row. */
function JlcpcbPrice(props: { readonly outcome: EstimateOutcome<JlcpcbEstimate> | null }) {
  const { outcome } = props;
  if (outcome === null) {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs" role="status">
        <Spinner className="size-3" />
        <T>Estimating</T>
      </span>
    );
  }
  if (outcome.status === "failed") {
    return (
      <span className="text-muted-foreground text-xs">
        <T>no estimate</T>
      </span>
    );
  }
  return <span className="text-sm tabular-nums">{formatEstimateTotal(outcome.estimate)}</span>;
}

/** What JLCPCB's price is made of, shown under its row when the row is clicked. */
function JlcpcbPriceDetails(props: { readonly outcome: EstimateOutcome<JlcpcbEstimate> | null }) {
  const resolveMessage = useMessages();
  const { outcome } = props;
  if (outcome === null) {
    return (
      <p className="text-muted-foreground">
        <T>Still estimating.</T>
      </p>
    );
  }
  if (outcome.status === "failed") {
    return (
      <p className="wrap-anywhere text-muted-foreground">
        <T>JLCPCB's price could not be estimated:</T> {outcome.message}
      </p>
    );
  }
  const { estimate } = outcome;
  const unpriced = estimate.unpricedDesignators;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground">
        <T>Estimated order:</T> {describeEstimateOrder(estimate)}
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        {estimate.rows.map((row) => (
          <Fragment key={row.label}>
            <dt>
              {row.label}
              {row.note === null ? null : (
                <span className="block text-muted-foreground">{row.note}</span>
              )}
            </dt>
            <dd className="text-right tabular-nums">{formatUsd(row.total)}</dd>
          </Fragment>
        ))}
        <dt className="border-t pt-1 font-medium">
          {unpriced.length
            ? resolveMessage(msg("Priced subtotal"))
            : resolveMessage(msg("Estimated total"))}
        </dt>
        <dd className="border-t pt-1 text-right font-medium tabular-nums">
          {formatUsd(estimate.total)}
        </dd>
      </dl>
      {estimate.lowTotal === estimate.highTotal ? null : (
        <p className="text-muted-foreground">
          <T>Likely between</T> {formatUsd(estimate.lowTotal)} and {formatUsd(estimate.highTotal)}.
        </p>
      )}
      {unpriced.length === 0 ? null : (
        <p>
          <T>Not in the price, because no JLCPCB part was found for them:</T> {unpriced.join(", ")}.
        </p>
      )}
      {estimate.destinationNote === null ? null : (
        <p className="text-muted-foreground">{estimate.destinationNote}</p>
      )}
    </div>
  );
}
