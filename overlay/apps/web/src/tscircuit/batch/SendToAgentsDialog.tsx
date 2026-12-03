import type { BatchCommand, BatchDevice, BatchSnapshot } from "@t3tools/contracts";
import { useState } from "react";

import { Button, InlineButton } from "~/components/ui/button";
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
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";

import { BatchField } from "./BatchField";
import { deviceStanding } from "./devices.logic";

type Mode = "auto" | "instructions" | "rule";
export type DispatchRequest = Pick<
  Extract<BatchCommand, { kind: "dispatch" }>,
  "instructions" | "ruleId" | "tierId"
>;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What "design and fix" does with these devices, so nobody is surprised by what is left alone. */
function autoPlan(devices: ReadonlyArray<BatchDevice>): string {
  const planned = devices.filter((device) => device.planned).length;
  const passing = devices.filter((device) => deviceStanding(device) === "passed").length;
  const fixed = devices.length - planned - passing;
  const parts = [
    ...(planned > 0
      ? [`${plural(planned, "planned device is", "planned devices are")} designed from the brief`]
      : []),
    ...(fixed > 0
      ? [
          `${plural(fixed, "device is", "devices are")} fixed until they build cleanly and meet the rules`,
        ]
      : []),
    ...(passing > 0
      ? [
          `${plural(passing, "device already passes and is", "devices already pass and are")} left alone`,
        ]
      : []),
  ];
  const sentence = parts.join(", ");
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/**
 * Hands the picked devices to agents. Each device gets an agent of its own at the starting tier,
 * and the server moves the ones that keep failing up the tiers.
 */
export function SendToAgentsDialog(props: {
  readonly devices: ReadonlyArray<BatchDevice>;
  readonly snapshot: BatchSnapshot;
  readonly initialRuleId: string | null;
  readonly onClose: () => void;
  /** Resolves true once the devices were sent, which closes the dialog. */
  readonly onSend: (request: DispatchRequest) => Promise<boolean>;
  readonly onEditTiers: () => void;
}) {
  const { snapshot, devices } = props;
  const [mode, setMode] = useState<Mode>(props.initialRuleId === null ? "auto" : "rule");
  const [instructions, setInstructions] = useState("");
  const [ruleId, setRuleId] = useState(props.initialRuleId ?? snapshot.rules[0]?.id ?? "");
  const [tierId, setTierId] = useState(snapshot.tiers[0]?.id ?? "");
  const [sending, setSending] = useState(false);

  const tier = snapshot.tiers.find((candidate) => candidate.id === tierId);
  const ready =
    mode === "auto" ||
    (mode === "instructions" && instructions.trim() !== "") ||
    (mode === "rule" && ruleId !== "");

  const send = async () => {
    setSending(true);
    const sent = await props.onSend({
      ...(mode === "instructions" ? { instructions: instructions.trim() } : {}),
      ...(mode === "rule" ? { ruleId } : {}),
      ...(tier === undefined ? {} : { tierId: tier.id }),
    });
    setSending(false);
    if (sent) props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Send {plural(devices.length, "device", "devices")} to agents</DialogTitle>
          <DialogDescription>
            Each device gets an agent of its own. {snapshot.agents.concurrency} work at a time, and
            the rest wait their turn.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BatchField label="What should they do?">
            <ToggleGroup
              aria-label="What the agents should do"
              value={[mode]}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "auto" || next === "instructions" || next === "rule") setMode(next);
              }}
            >
              <Toggle value="auto">Design and fix</Toggle>
              <Toggle value="instructions">Follow instructions</Toggle>
              {snapshot.rules.length > 0 ? <Toggle value="rule">Meet a rule</Toggle> : null}
            </ToggleGroup>
          </BatchField>

          {mode === "auto" ? (
            <p className="text-muted-foreground text-sm">{autoPlan(devices)}</p>
          ) : null}
          {mode === "instructions" ? (
            <Textarea
              rows={4}
              autoFocus
              aria-label="Instructions for each device's agent"
              placeholder="What to do to each device, such as: add an M3 mounting hole in every corner."
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          ) : null}
          {mode === "rule" ? (
            <Select value={ruleId} onValueChange={(value) => setRuleId(String(value))}>
              <SelectTrigger size="sm" className="w-full" aria-label="Rule">
                <SelectValue>
                  {(value: string) =>
                    snapshot.rules.find((rule) => rule.id === value)?.title ?? "Pick a rule"
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {snapshot.rules.map((rule) => (
                  <SelectItem key={rule.id} value={rule.id}>
                    {rule.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {snapshot.tiers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              This project has no model tiers, so this chat's model does all of it.{" "}
              <InlineButton onClick={props.onEditTiers}>Set up tiers</InlineButton> to start every
              device on a cheaper model.
            </p>
          ) : (
            <BatchField label="Start at" hint="A device that still fails moves up to the next tier">
              <Select value={tierId} onValueChange={(value) => setTierId(String(value))}>
                <SelectTrigger size="sm" className="w-full" aria-label="Starting tier">
                  <SelectValue>
                    {(value: string) => {
                      const shown = snapshot.tiers.find((candidate) => candidate.id === value);
                      return shown === undefined
                        ? "Pick a tier"
                        : `${shown.label} · ${shown.model}`;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {snapshot.tiers.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.label} · {candidate.model}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BatchField>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={props.onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || sending} onClick={() => void send()}>
            {sending ? <Spinner /> : null}
            Send to agents
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
