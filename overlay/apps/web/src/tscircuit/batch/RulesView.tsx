import type { BatchRule, BatchSnapshot } from "@t3tools/contracts";
import {
  BotIcon,
  CircleAlertIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { BatchField } from "./BatchField";
import { slugOf, tallyRules } from "./devices.logic";
import { ruleCheckPrompt } from "./prompts";

const scopeText = (rule: BatchRule): string => {
  switch (rule.scope.kind) {
    case "all":
      return "Every device";
    case "tags":
      return `Devices tagged ${rule.scope.tags.join(", ")}`;
    case "devices":
      return rule.scope.deviceIds.length === 1
        ? "1 named device"
        : `${rule.scope.deviceIds.length} named devices`;
  }
};

export interface RuleActions {
  readonly busy: boolean;
  readonly onCheck: (ruleId: string) => void;
  /** Hands the devices failing the rule to agents. */
  readonly onFix: (ruleId: string) => void;
  readonly onShowFailing: (ruleId: string) => void;
  readonly onDelete: (ruleId: string) => void;
  readonly onAddToPrompt: (text: string) => void;
  /** Resolves true once the rule was saved. */
  readonly onCreate: (rule: {
    readonly id: string;
    readonly title: string;
    readonly requirement: string;
  }) => Promise<boolean>;
}

function NewRuleDialog(props: {
  readonly taken: ReadonlySet<string>;
  readonly onClose: () => void;
  readonly onCreate: RuleActions["onCreate"];
  readonly onAddToPrompt: RuleActions["onAddToPrompt"];
}) {
  const [title, setTitle] = useState("");
  const [requirement, setRequirement] = useState("");
  const [saving, setSaving] = useState(false);
  const id = slugOf(title);
  const taken = props.taken.has(id);

  const create = async (askForCheck: boolean) => {
    setSaving(true);
    const rule = { id, title: title.trim(), requirement: requirement.trim() };
    const created = await props.onCreate(rule);
    setSaving(false);
    if (!created) return;
    if (askForCheck) props.onAddToPrompt(ruleCheckPrompt(rule));
    props.onClose();
  };

  const ready = id !== "" && !taken && requirement.trim() !== "" && !saving;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New rule</DialogTitle>
          <DialogDescription>
            Something every device must meet. Device agents are told the project's rules, and a rule
            with a check is tested against every board that is built.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BatchField
            label="Name"
            htmlFor="rule-name"
            {...(taken ? { hint: "A rule with this name exists" } : {})}
          >
            <Input
              id="rule-name"
              size="sm"
              autoFocus
              placeholder="Four mounting holes"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </BatchField>
          <BatchField label="What must hold" htmlFor="rule-requirement">
            <Textarea
              id="rule-requirement"
              rows={4}
              placeholder="Every board has an M3 mounting hole 3 mm in from each corner."
              value={requirement}
              onChange={(event) => setRequirement(event.target.value)}
            />
          </BatchField>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="outline" disabled={!ready} onClick={() => void create(false)}>
            Save
          </Button>
          <Button disabled={!ready} onClick={() => void create(true)}>
            {saving ? <Spinner /> : null}
            Save and ask for a check
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function RuleCard(props: {
  readonly rule: BatchRule;
  readonly tally: { readonly pass: number; readonly fail: number; readonly waived: number };
  readonly actions: RuleActions;
}) {
  const { rule, tally, actions } = props;
  return (
    <li className="space-y-2 rounded-lg border border-border/70 bg-card p-3">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-medium text-sm">{rule.title}</div>
          <div className="text-2xs text-muted-foreground">{scopeText(rule)}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {tally.fail > 0 ? (
            <Badge variant="error" size="sm">
              {tally.fail} failing
            </Badge>
          ) : null}
          {tally.pass > 0 ? (
            <Badge variant="success" size="sm">
              {tally.pass} passing
            </Badge>
          ) : null}
          {tally.waived > 0 ? (
            <Badge variant="outline" size="sm">
              {tally.waived} waived
            </Badge>
          ) : null}
        </div>
      </div>
      {rule.requirement ? (
        <p className="line-clamp-3 whitespace-pre-line text-muted-foreground text-sm">
          {rule.requirement}
        </p>
      ) : null}
      {rule.checkFailure !== null ? (
        <p className="flex items-start gap-1.5 text-destructive-foreground text-xs">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          The check could not run: {rule.checkFailure}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {rule.hasCheck ? (
          <Button
            size="xs"
            variant="outline"
            disabled={actions.busy}
            onClick={() => actions.onCheck(rule.id)}
          >
            <RefreshCwIcon />
            Check again
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => actions.onAddToPrompt(ruleCheckPrompt(rule))}
                >
                  <MessageSquarePlusIcon />
                  Ask for a check
                </Button>
              }
            />
            <TooltipPopup side="bottom">
              Without a check, nothing tests boards against this rule. Agents are still told it.
            </TooltipPopup>
          </Tooltip>
        )}
        {tally.fail > 0 ? (
          <>
            <Button size="xs" variant="outline" onClick={() => actions.onShowFailing(rule.id)}>
              Show failing
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={actions.busy}
              onClick={() => actions.onFix(rule.id)}
            >
              <BotIcon />
              Fix {tally.fail} with agents
            </Button>
          </>
        ) : null}
        <span className="ms-auto">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Delete the rule ${rule.title}`}
                  disabled={actions.busy}
                  onClick={() => actions.onDelete(rule.id)}
                >
                  <Trash2Icon />
                </Button>
              }
            />
            <TooltipPopup side="bottom">Delete this rule and its check</TooltipPopup>
          </Tooltip>
        </span>
      </div>
    </li>
  );
}

/** The project's rules, each with how the devices stand against it. */
export function RulesView(props: {
  readonly snapshot: BatchSnapshot;
  readonly actions: RuleActions;
}) {
  const { snapshot, actions } = props;
  const [creating, setCreating] = useState(false);
  const tallies = tallyRules(snapshot.devices);
  const dialog = creating ? (
    <NewRuleDialog
      taken={new Set(snapshot.rules.map((rule) => rule.id))}
      onClose={() => setCreating(false)}
      onCreate={actions.onCreate}
      onAddToPrompt={actions.onAddToPrompt}
    />
  ) : null;

  if (snapshot.rules.length === 0) {
    return (
      <Empty className="min-h-0 flex-1">
        <EmptyHeader>
          <EmptyTitle>No rules yet</EmptyTitle>
          <EmptyDescription>
            A rule is something every device must meet, such as a minimum trace width or a part
            every board carries. Agents are held to the rules, and a rule with a check is tested
            against every board that is built.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" onClick={() => setCreating(true)}>
            <PlusIcon />
            New rule
          </Button>
        </EmptyContent>
        {dialog}
      </Empty>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <ul className="space-y-2">
        {snapshot.rules.map((rule) => (
          <RuleCard
            key={rule.id}
            rule={rule}
            tally={tallies.get(rule.id) ?? { pass: 0, fail: 0, waived: 0 }}
            actions={actions}
          />
        ))}
      </ul>
      <div className="pt-3">
        <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
          <PlusIcon />
          New rule
        </Button>
      </div>
      {dialog}
    </div>
  );
}
