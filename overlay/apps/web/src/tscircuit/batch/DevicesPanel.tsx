/**
 * tscircuit batch: the Devices tab. One chat works on many devices, so the panel beside it shows
 * all of them at once: what each looks like, whether it builds, and what is being done to it.
 * Devices are picked here and then built, handed to agents, held to rules or laid out on panels.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  BatchCommand,
  BatchDevice,
  BatchSnapshot,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  ArrowDownUpIcon,
  BotIcon,
  ChevronDownIcon,
  EllipsisIcon,
  HammerIcon,
  LayoutGridIcon,
  LayoutPanelTopIcon,
  ListIcon,
  MessageSquarePlusIcon,
  SquareIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { FILE_SURFACE_SUBHEADER_CLASS } from "~/components/files/fileSurfaceChrome";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { buildThreadRouteParams } from "~/threadRoutes";

import { appendToPrompt } from "../circuitViews";
import { type BatchCommandOutcome, sendBatchCommand } from "./batchRpc";
import { AgentsView, RunBar } from "./AgentsView";
import type { DeviceFileSource } from "./DeviceRender";
import { DeviceGrid, DeviceList } from "./DeviceViews";
import {
  countByFilter,
  DEVICE_FILTERS,
  DEVICE_SORTS,
  type DeviceFilter,
  type DeviceQuery,
  type DeviceSort,
  deviceStanding,
  pruneSelection,
  queryDevices,
  runDevices,
  selectionAfterClick,
  tagsInUse,
  tallyRun,
} from "./devices.logic";
import { PanelizeDialog, type PanelRequest } from "./PanelizeDialog";
import { PanelsView } from "./PanelsView";
import { planBatchPrompt, selectedDevicesPrompt } from "./prompts";
import { type RuleActions, RulesView } from "./RulesView";
import { type DispatchRequest, SendToAgentsDialog } from "./SendToAgentsDialog";
import { TiersDialog } from "./TiersDialog";
import { useBatchSnapshot } from "./useBatchSnapshot";

const LAYOUT_STORAGE_KEY = "tscircuit-batch:devices-layout";
type Layout = "grid" | "list";
const readLayout = (): Layout =>
  getLocalStorageItem(LAYOUT_STORAGE_KEY, Schema.String) === "list" ? "list" : "grid";

type View = "devices" | "agents" | "panels" | "rules";
type OpenDialog =
  | {
      readonly kind: "agents";
      readonly deviceIds: ReadonlyArray<string>;
      readonly ruleId: string | null;
    }
  | { readonly kind: "panel"; readonly deviceIds: ReadonlyArray<string> }
  | { readonly kind: "tiers" }
  | null;

const NO_QUERY: DeviceQuery = {
  filter: "all",
  search: "",
  tags: [],
  sort: "name",
  failingRule: null,
};
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

interface DevicesPanelProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
  readonly composerDraftTarget: ComposerThreadTarget;
}

export default function DevicesPanel(props: DevicesPanelProps) {
  const { state, refresh } = useBatchSnapshot({
    environmentId: props.environmentId,
    cwd: props.cwd,
    visible: props.visible,
    workspaceMutationId: props.workspaceMutationId,
  });

  if (props.cwd === undefined) {
    return (
      <PanelNotice
        title="No project folder"
        description="Devices are the board files in a project. Open this thread in a project to see them."
      />
    );
  }
  if (state.status === "loading") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Spinner size="lg" />
      </div>
    );
  }
  if (state.status === "failed") {
    return (
      <PanelNotice
        title="Could not list this project's devices"
        description="The server that holds the project did not answer."
      >
        <Button size="sm" variant="outline" onClick={refresh}>
          Try again
        </Button>
      </PanelNotice>
    );
  }
  if (!state.snapshot.enabled) {
    return <OrdinaryProject environmentId={props.environmentId} cwd={props.cwd} onMade={refresh} />;
  }
  return <Devices {...props} cwd={props.cwd} snapshot={state.snapshot} onRefresh={refresh} />;
}

/** What the tab says in a project that is not a batch project, with the way to make it one. */
function OrdinaryProject(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly onMade: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    const outcome = await sendBatchCommand(props.environmentId, props.cwd, {
      kind: "setEnabled",
      enabled: true,
    });
    setBusy(false);
    if (!outcome.ok) toastManager.add({ type: "error", title: outcome.message });
    props.onMade();
  };
  return (
    <PanelNotice
      title="This project builds one device"
      description="A batch project holds many. One chat plans them, gives each to an agent of its own on the model tier you choose, holds them to shared rules and lays them out on panels."
    >
      <Button size="sm" disabled={busy} onClick={() => void make()}>
        Make this a batch project
      </Button>
      <p className="text-muted-foreground text-xs">
        Adds tscircuit.batch.json to the project. Its files stay as they are.
      </p>
    </PanelNotice>
  );
}

function PanelNotice(props: {
  readonly title: string;
  readonly description: string;
  readonly children?: React.ReactNode;
}) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.children ? <EmptyContent>{props.children}</EmptyContent> : null}
    </Empty>
  );
}

function Devices(
  props: DevicesPanelProps & {
    readonly cwd: string;
    readonly snapshot: BatchSnapshot;
    readonly onRefresh: () => void;
  },
) {
  const { snapshot, environmentId, cwd } = props;
  const navigate = useNavigate();
  const [view, setView] = useState<View>("devices");
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [query, setQuery] = useState<DeviceQuery>(NO_QUERY);
  const [selection, setSelection] = useState<{
    readonly ids: ReadonlySet<string>;
    readonly anchor: string | null;
  }>({ ids: new Set(), anchor: null });
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  /** A finished run's summary stays on Devices until it is waved away or another run starts. */
  const [dismissedRun, setDismissedRun] = useState<string | null>(null);

  const devices = snapshot.devices.filter((device) => device.kind === "device");
  const panels = snapshot.devices.filter((device) => device.kind === "panel");
  const shown = queryDevices(devices, query);
  const shownIds = shown.map((device) => device.id);
  const selected = pruneSelection(selection.ids, devices);
  const selectedDevices = devices.filter((device) => selected.has(device.id));
  const counts = countByFilter(devices);
  const tags = tagsInUse(devices);
  const outOfDate = snapshot.devices.filter((device) => {
    const standing = deviceStanding(device);
    return standing === "stale" || standing === "unbuilt";
  }).length;
  const building = snapshot.builds.running + snapshot.builds.queued;
  const agentsAtWork = snapshot.agents.working + snapshot.agents.queued;
  const agentRun = snapshot.agents.run;
  const failingRule = snapshot.rules.find((rule) => rule.id === query.failingRule);
  // A chat that has not been started yet is no thread a device's agent could belong to.
  const isDraft = typeof props.composerDraftTarget === "string";
  const noTsci = snapshot.toolchain.status === "missing";

  const source: DeviceFileSource = {
    environmentId,
    threadId: props.threadRef.threadId,
    draft: isDraft,
    cwd,
  };

  const send = async (command: BatchCommand): Promise<BatchCommandOutcome> => {
    setBusy(true);
    const outcome = await sendBatchCommand(environmentId, cwd, command);
    setBusy(false);
    if (!outcome.ok) toastManager.add({ type: "error", title: outcome.message });
    props.onRefresh();
    return outcome;
  };

  /** Runs a command and says so when it applied to nothing, with the first reason why. */
  const run = async (command: BatchCommand, nothingDone: string) => {
    const outcome = await send(command);
    if (outcome.ok && outcome.result.affected === 0) {
      toastManager.add({
        type: "info",
        title: nothingDone,
        description: outcome.result.skipped[0]?.reason,
      });
    }
  };

  const leaveBatch = async () => {
    const confirmed =
      (await requestConfirmDialog(
        [
          "Make this a single-device project?",
          "Agents and builds that are running stop. Devices, rules and panels stay as files. The model tiers set for this project are forgotten.",
        ].join("\n"),
      )) ?? true;
    if (confirmed) await send({ kind: "setEnabled", enabled: false });
  };

  const addToPrompt = (text: string) => {
    const store = useComposerDraftStore.getState();
    const existing = store.getComposerDraft(props.composerDraftTarget)?.prompt ?? "";
    store.setPrompt(props.composerDraftTarget, appendToPrompt(existing, text));
    toastManager.add({ type: "success", title: "Added to your prompt" });
  };

  const openDevice = (device: BatchDevice) =>
    useRightPanelStore.getState().openFile(props.threadRef, device.id);

  const openThread = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });

  const openAgent = (device: BatchDevice) => {
    const threadId = device.agent?.threadId;
    if (threadId) openThread(threadId);
  };

  const stopAllAgents = () =>
    void run({ kind: "stopAgents", devices: { kind: "all" } }, "No agents were working");

  const onPick = (device: BatchDevice, range: boolean) =>
    setSelection((current) => ({
      ids: selectionAfterClick({
        selected: pruneSelection(current.ids, devices),
        shown: shownIds,
        clicked: device.id,
        anchor: current.anchor,
        range,
      }),
      anchor: device.id,
    }));

  const pickLayout = (next: Layout) => {
    setLayout(next);
    setLocalStorageItem(LAYOUT_STORAGE_KEY, next, Schema.String);
  };

  const allShownSelected = shownIds.length > 0 && shownIds.every((id) => selected.has(id));
  const toggleAllShown = () =>
    setSelection((current) => {
      const next = new Set(pruneSelection(current.ids, devices));
      for (const id of shownIds) {
        if (allShownSelected) next.delete(id);
        else next.add(id);
      }
      return { ids: next, anchor: null };
    });

  const askForAgents = (deviceIds: ReadonlyArray<string>, ruleId: string | null) => {
    if (isDraft) {
      toastManager.add({
        type: "info",
        title: "Send this chat's first message first",
        description: "Device agents work for a chat, and this one has not been started yet.",
      });
      return;
    }
    setDialog({ kind: "agents", deviceIds, ruleId });
  };

  const dispatch = async (deviceIds: ReadonlyArray<string>, request: DispatchRequest) => {
    const outcome = await send({
      kind: "dispatch",
      devices: { kind: "devices", deviceIds },
      threadId: props.threadRef.threadId,
      ...request,
    });
    if (!outcome.ok) return false;
    const { affected, skipped } = outcome.result;
    // The agents at work are what there is to look at now. Only what did not go needs saying.
    if (affected > 0) setView("agents");
    if (affected === 0 || skipped.length > 0) {
      toastManager.add({
        type: affected > 0 ? "success" : "info",
        title:
          affected > 0
            ? `${plural(affected, "device", "devices")} sent to agents`
            : "Nothing was sent to agents",
        description:
          skipped.length > 0
            ? `${plural(skipped.length, "device was", "devices were")} left out. ${skipped[0]?.reason ?? ""}`
            : undefined,
      });
    }
    return true;
  };

  const savePanel = async (request: PanelRequest) => {
    const outcome = await send({ kind: "savePanel", ...request });
    if (!outcome.ok) return false;
    const made = outcome.result.created?.length ?? 0;
    toastManager.add({
      type: made > 0 ? "success" : "info",
      title: made > 0 ? `${plural(made, "panel", "panels")} laid out` : "No panel was laid out",
      description: outcome.result.skipped[0]
        ? `${plural(outcome.result.skipped.length, "device was", "devices were")} left out. ${outcome.result.skipped[0].reason}`
        : undefined,
    });
    if (made > 0) setView("panels");
    return true;
  };

  const ruleActions: RuleActions = {
    busy,
    onCheck: (ruleId) =>
      void run(
        { kind: "checkRules", devices: { kind: "all" }, ruleIds: [ruleId] },
        "No built device is in this rule's scope",
      ),
    onFix: (ruleId) =>
      askForAgents(
        devices
          .filter((device) =>
            device.rules.some((rule) => rule.ruleId === ruleId && rule.outcome === "fail"),
          )
          .map((device) => device.id),
        ruleId,
      ),
    onShowFailing: (ruleId) => {
      setQuery({ ...NO_QUERY, failingRule: ruleId });
      setView("devices");
    },
    onDelete: (ruleId) => void send({ kind: "deleteRule", id: ruleId }),
    onAddToPrompt: addToPrompt,
    onCreate: async (rule) =>
      (await send({ kind: "saveRule", ...rule, scope: { kind: "all" } })).ok,
  };

  const dialogDevices = (ids: ReadonlyArray<string>) => {
    const wanted = new Set(ids);
    return devices.filter((device) => wanted.has(device.id));
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" aria-label="Devices">
      <div className={cn(FILE_SURFACE_SUBHEADER_CLASS, "justify-between")}>
        <ToggleGroup
          aria-label="View"
          value={[view]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "devices" || next === "agents" || next === "panels" || next === "rules") {
              setView(next);
            }
          }}
        >
          <Toggle value="devices">
            Devices
            <span className="text-muted-foreground tabular-nums">{devices.length}</span>
          </Toggle>
          <Toggle value="agents">
            Agents
            {agentsAtWork > 0 ? (
              <span className="text-muted-foreground tabular-nums">{agentsAtWork}</span>
            ) : null}
          </Toggle>
          <Toggle value="panels">
            Panels
            <span className="text-muted-foreground tabular-nums">{panels.length}</span>
          </Toggle>
          <Toggle value="rules">
            Rules
            <span className="text-muted-foreground tabular-nums">{snapshot.rules.length}</span>
          </Toggle>
        </ToggleGroup>
        <div className="flex shrink-0 items-center gap-1">
          <BuildControl
            outOfDate={outOfDate}
            building={building}
            disabled={busy || snapshot.devices.length === 0 || noTsci}
            onBuildOutOfDate={() =>
              run({ kind: "build", devices: { kind: "stale" } }, "Every device is up to date")
            }
            onBuildAll={() =>
              run({ kind: "build", devices: { kind: "all" }, force: true }, "Nothing to build")
            }
            onStop={() =>
              run({ kind: "cancelBuilds", devices: { kind: "all" } }, "No builds were running")
            }
          />
          <Menu>
            <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label="More" />}>
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end" width="content">
              <MenuItem onClick={() => setDialog({ kind: "tiers" })}>Model tiers…</MenuItem>
              <MenuItem onClick={props.onRefresh}>Look at the project's files again</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => void leaveBatch()}>
                Make this a single-device project…
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {view !== "agents" && agentRun !== null && agentRun.id !== dismissedRun ? (
        <RunBar
          run={agentRun}
          tally={tallyRun(runDevices(devices, agentRun.id))}
          busy={busy}
          onStop={stopAllAgents}
          onSeeAgents={() => setView("agents")}
          onDismiss={agentRun.finishedAt === null ? undefined : () => setDismissedRun(agentRun.id)}
        />
      ) : null}
      {building > 0 ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-muted-foreground text-xs"
        >
          <Spinner className="size-3.5" />
          Building {snapshot.builds.running}
          {snapshot.builds.queued > 0 ? `, ${snapshot.builds.queued} waiting` : ""}
        </div>
      ) : null}

      {noTsci && snapshot.devices.length > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-warning-foreground text-xs">
          <span>tsci was not found for this project, so devices cannot be built here.</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => addToPrompt("Install tscircuit in this project so `tsci build` works.")}
          >
            Ask the agent to install it
          </Button>
        </div>
      ) : null}

      {view === "agents" ? (
        <AgentsView
          environmentId={environmentId}
          source={source}
          devices={devices}
          agents={snapshot.agents}
          rules={snapshot.rules}
          tiers={snapshot.tiers}
          busy={busy}
          onOpenThread={openThread}
          onOpenDevice={openDevice}
          onStop={(deviceIds) =>
            void run(
              { kind: "stopAgents", devices: { kind: "devices", deviceIds } },
              "That agent had already ended",
            )
          }
          onStopAll={stopAllAgents}
          onSendAgain={(deviceIds) => askForAgents(deviceIds, null)}
        />
      ) : view === "panels" ? (
        <PanelsView panels={panels} devices={devices} source={source} onOpen={openDevice} />
      ) : view === "rules" ? (
        <RulesView snapshot={snapshot} actions={ruleActions} />
      ) : devices.length === 0 ? (
        <PanelNotice
          title="No devices yet"
          description="A device is a board file in this project. Describe what you want made and the agent plans the devices; each one shows up here as it is planned, designed and built."
        >
          <Button size="sm" onClick={() => addToPrompt(planBatchPrompt)}>
            <MessageSquarePlusIcon />
            Plan a batch of devices
          </Button>
        </PanelNotice>
      ) : (
        <>
          <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  size="compact"
                  type="search"
                  aria-label="Search devices"
                  placeholder="Search devices"
                  value={query.search}
                  onChange={(event) =>
                    setQuery((current) => ({ ...current, search: event.target.value }))
                  }
                />
              </div>
              {tags.length > 0 ? (
                <TagFilter
                  tags={tags}
                  chosen={query.tags}
                  onChange={(next) => setQuery((current) => ({ ...current, tags: next }))}
                />
              ) : null}
              <SortControl
                sort={query.sort}
                onChange={(sort) => setQuery((current) => ({ ...current, sort }))}
              />
              <ToggleGroup
                aria-label="Layout"
                value={[layout]}
                onValueChange={(value) => {
                  const next = value[0];
                  if (next === "grid" || next === "list") pickLayout(next);
                }}
              >
                <Toggle value="grid" aria-label="Grid">
                  <LayoutGridIcon />
                </Toggle>
                <Toggle value="list" aria-label="List">
                  <ListIcon />
                </Toggle>
              </ToggleGroup>
            </div>
            <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
              <ToggleGroup
                aria-label="Show"
                value={[query.filter]}
                onValueChange={(value) => {
                  const next = value[0] as DeviceFilter | undefined;
                  setQuery((current) => ({ ...current, filter: next ?? "all" }));
                }}
              >
                {DEVICE_FILTERS.filter(
                  ({ id }) => id === "all" || counts[id] > 0 || id === query.filter,
                ).map(({ id, label }) => (
                  <Toggle key={id} value={id}>
                    {label}
                    <span className="text-muted-foreground tabular-nums">{counts[id]}</span>
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
            {failingRule !== undefined ? (
              <div>
                <Badge
                  variant="error"
                  render={
                    <button
                      type="button"
                      aria-label={`Stop showing only devices that fail ${failingRule.title}`}
                      onClick={() => setQuery((current) => ({ ...current, failingRule: null }))}
                    />
                  }
                >
                  Failing: {failingRule.title}
                  <XIcon aria-hidden />
                </Badge>
              </div>
            ) : null}
          </div>

          {shown.length === 0 ? (
            <PanelNotice
              title="No devices match"
              description="Nothing in this project fits the search and filters."
            >
              <Button size="sm" variant="outline" onClick={() => setQuery(NO_QUERY)}>
                Clear filters
              </Button>
            </PanelNotice>
          ) : layout === "grid" ? (
            <DeviceGrid
              devices={shown}
              rules={snapshot.rules}
              selected={selected}
              source={source}
              onPick={onPick}
              onOpen={openDevice}
              onOpenAgent={openAgent}
            />
          ) : (
            <DeviceList
              devices={shown}
              rules={snapshot.rules}
              selected={selected}
              allSelected={allShownSelected}
              onToggleAll={toggleAllShown}
              onPick={onPick}
              onOpen={openDevice}
              onOpenAgent={openAgent}
            />
          )}

          {snapshot.truncated ? (
            <div className="shrink-0 border-t border-border/60 px-3 py-1.5 text-muted-foreground text-xs">
              This project has more board files than are listed here.
            </div>
          ) : null}

          {selectedDevices.length > 0 ? (
            <SelectionBar
              count={selectedDevices.length}
              shownCount={shownIds.length}
              agentsWorking={selectedDevices.some((device) => deviceStanding(device) === "working")}
              busy={busy}
              canBuild={!noTsci}
              onSelectAll={toggleAllShown}
              onClear={() => setSelection({ ids: new Set(), anchor: null })}
              onBuild={() =>
                run(
                  {
                    kind: "build",
                    devices: { kind: "devices", deviceIds: [...selected] },
                    force: true,
                  },
                  "None of these could be built",
                )
              }
              onAgents={() => askForAgents([...selected], null)}
              onStopAgents={() =>
                run(
                  { kind: "stopAgents", devices: { kind: "devices", deviceIds: [...selected] } },
                  "None of these had an agent working",
                )
              }
              onPanelize={() => setDialog({ kind: "panel", deviceIds: [...selected] })}
              onAddToPrompt={() => addToPrompt(selectedDevicesPrompt(selectedDevices))}
            />
          ) : null}
        </>
      )}

      {dialog?.kind === "agents" ? (
        <SendToAgentsDialog
          devices={dialogDevices(dialog.deviceIds)}
          snapshot={snapshot}
          initialRuleId={dialog.ruleId}
          onClose={() => setDialog(null)}
          onSend={(request) => dispatch(dialog.deviceIds, request)}
          onEditTiers={() => setDialog({ kind: "tiers" })}
        />
      ) : null}
      {dialog?.kind === "panel" ? (
        <PanelizeDialog
          devices={dialogDevices(dialog.deviceIds)}
          takenNames={
            new Set(
              panels.map((panel) =>
                panel.id.replace(/^panels\//, "").replace(/(?:-\d+)?\.circuit\.tsx$/, ""),
              ),
            )
          }
          onClose={() => setDialog(null)}
          onSave={savePanel}
        />
      ) : null}
      {dialog?.kind === "tiers" ? (
        <TiersDialog
          environmentId={environmentId}
          tiers={snapshot.tiers}
          onClose={() => setDialog(null)}
          onSave={async (tiers) => (await send({ kind: "setTiers", tiers })).ok}
        />
      ) : null}
    </section>
  );
}

function SelectionBar(props: {
  readonly count: number;
  readonly shownCount: number;
  readonly agentsWorking: boolean;
  readonly busy: boolean;
  readonly canBuild: boolean;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onBuild: () => void;
  readonly onAgents: () => void;
  readonly onStopAgents: () => void;
  readonly onPanelize: () => void;
  readonly onAddToPrompt: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-popover px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium text-sm tabular-nums">{props.count} selected</span>
        {props.shownCount > props.count ? (
          <Button size="xs" variant="ghost-muted" onClick={props.onSelectAll}>
            Select all {props.shownCount}
          </Button>
        ) : null}
        <span className="ms-auto">
          <Button size="xs" variant="ghost-muted" onClick={props.onClear}>
            <XIcon />
            Clear
          </Button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" disabled={props.busy} onClick={props.onAgents}>
          <BotIcon />
          Send to agents
        </Button>
        {props.agentsWorking ? (
          <Button size="xs" variant="outline" disabled={props.busy} onClick={props.onStopAgents}>
            <SquareIcon />
            Stop agents
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={props.busy || !props.canBuild}
          onClick={props.onBuild}
        >
          <HammerIcon />
          Build
        </Button>
        <Button size="xs" variant="outline" disabled={props.busy} onClick={props.onPanelize}>
          <LayoutPanelTopIcon />
          Panelize
        </Button>
        <Button size="xs" variant="outline" onClick={props.onAddToPrompt}>
          <MessageSquarePlusIcon />
          Add to prompt
        </Button>
      </div>
    </div>
  );
}

function BuildControl(props: {
  readonly outOfDate: number;
  readonly building: number;
  readonly disabled: boolean;
  readonly onBuildOutOfDate: () => void;
  readonly onBuildAll: () => void;
  readonly onStop: () => void;
}) {
  return (
    <div className="flex items-center">
      {props.building > 0 ? (
        <Button size="xs" variant="outline" onClick={props.onStop}>
          <SquareIcon />
          Stop builds
        </Button>
      ) : (
        <Button
          size="xs"
          variant="outline"
          disabled={props.disabled || props.outOfDate === 0}
          onClick={props.onBuildOutOfDate}
        >
          <HammerIcon />
          {props.outOfDate === 0 ? "Built" : `Build ${props.outOfDate}`}
        </Button>
      )}
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="More build actions"
              disabled={props.disabled}
            />
          }
        >
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          <MenuItem disabled={props.outOfDate === 0} onClick={props.onBuildOutOfDate}>
            Build what is out of date
          </MenuItem>
          <MenuItem onClick={props.onBuildAll}>Build everything again</MenuItem>
          <MenuSeparator />
          <MenuItem disabled={props.building === 0} onClick={props.onStop}>
            Stop builds
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function TagFilter(props: {
  readonly tags: ReadonlyArray<{ readonly tag: string; readonly count: number }>;
  readonly chosen: ReadonlyArray<string>;
  readonly onChange: (tags: ReadonlyArray<string>) => void;
}) {
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
        <TagIcon aria-hidden />
        {props.chosen.length === 0 ? "Tags" : props.chosen.join(", ")}
      </MenuTrigger>
      <MenuPopup align="end" width="content">
        {props.tags.map(({ tag, count }) => (
          <MenuCheckboxItem
            key={tag}
            checked={props.chosen.includes(tag)}
            onCheckedChange={(checked) =>
              props.onChange(
                checked
                  ? [...props.chosen, tag]
                  : props.chosen.filter((candidate) => candidate !== tag),
              )
            }
          >
            <span className="flex items-center justify-between gap-4">
              {tag}
              <span className="text-muted-foreground tabular-nums">{count}</span>
            </span>
          </MenuCheckboxItem>
        ))}
        {props.chosen.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => props.onChange([])}>Clear tags</MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function SortControl(props: {
  readonly sort: DeviceSort;
  readonly onChange: (sort: DeviceSort) => void;
}) {
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={<Button size="icon-xs" variant="ghost-muted" aria-label="Sort devices" />}
            />
          }
        >
          <ArrowDownUpIcon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup side="bottom">Sort</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end" width="content">
        <MenuRadioGroup
          value={props.sort}
          onValueChange={(value) => {
            const next = DEVICE_SORTS.find(({ id }) => id === value);
            if (next) props.onChange(next.id);
          }}
        >
          {DEVICE_SORTS.map(({ id, label }) => (
            <MenuRadioItem key={id} value={id}>
              {label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
