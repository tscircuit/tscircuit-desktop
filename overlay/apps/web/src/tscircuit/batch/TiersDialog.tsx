import { useAtomValue } from "@effect/atom-react";
import type { BatchTier, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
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
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  getDefaultProviderInstanceModel,
  providerInstanceEntriesFor,
  resolveSelectableProviderInstanceEntry,
} from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

import { slugOf } from "./devices.logic";

interface TierRow {
  /** Stays with the row while its label, and so its id, is edited. */
  readonly key: number;
  readonly label: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly maxAttempts: number;
  readonly options: BatchTier["options"];
}

const SUGGESTED_LABELS = ["Fast", "Standard", "Strong", "Expert", "Tier 5", "Tier 6"];
const MAX_TIERS = 6;

/** Tier ids come from the labels, made distinct where two labels read the same. */
function tiersOf(rows: ReadonlyArray<TierRow>): BatchTier[] {
  const taken = new Set<string>();
  return rows.map((row, index) => {
    const base = slugOf(row.label) || `tier-${index + 1}`;
    let id = base;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
    taken.add(id);
    return {
      id,
      label: row.label.trim() || `Tier ${index + 1}`,
      instanceId: row.instanceId,
      model: row.model,
      maxAttempts: row.maxAttempts,
      ...(row.options === undefined ? {} : { options: row.options }),
    };
  });
}

/**
 * The project's model tiers, cheapest first. Every device starts at the first tier, and one that
 * still fails after a tier's attempts moves to the next, so the strong model sees only the hard
 * ones.
 */
export function TiersDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly tiers: ReadonlyArray<BatchTier>;
  readonly onClose: () => void;
  /** Resolves true once the tiers were saved, which closes the dialog. */
  readonly onSave: (tiers: ReadonlyArray<BatchTier>) => Promise<boolean>;
}) {
  const { environmentId } = props;
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const [rows, setRows] = useState<ReadonlyArray<TierRow>>(() =>
    props.tiers.map((tier, key) => ({
      key,
      label: tier.label,
      instanceId: tier.instanceId,
      model: tier.model,
      maxAttempts: tier.maxAttempts,
      options: tier.options,
    })),
  );
  const [nextKey, setNextKey] = useState(props.tiers.length);
  const [saving, setSaving] = useState(false);

  const change = (key: number, patch: Partial<TierRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const move = (index: number, by: -1 | 1) =>
    setRows((current) => {
      const next = [...current];
      const [row] = next.splice(index, 1);
      if (row !== undefined) next.splice(index + by, 0, row);
      return next;
    });
  const add = () => {
    // A new tier starts on the model of the one above it, or the first provider that is set up.
    const last = rows.at(-1);
    const entry = resolveSelectableProviderInstanceEntry(instanceEntries, last?.instanceId);
    if (entry === undefined) return;
    const model =
      last?.instanceId === entry.instanceId
        ? last.model
        : getDefaultProviderInstanceModel(providers, entry.instanceId);
    if (model === undefined) return;
    setRows((current) => [
      ...current,
      {
        key: nextKey,
        label: SUGGESTED_LABELS[current.length] ?? `Tier ${current.length + 1}`,
        instanceId: entry.instanceId,
        model,
        maxAttempts: current.length === 0 ? 2 : 1,
        options: undefined,
      },
    ]);
    setNextKey((key) => key + 1);
  };

  const save = async () => {
    setSaving(true);
    const saved = await props.onSave(tiersOf(rows));
    setSaving(false);
    if (saved) props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Model tiers</DialogTitle>
          <DialogDescription>
            Cheapest first. Every device starts on the first tier. One that still fails its build or
            a rule after a tier's attempts moves up, so the strongest model only sees the hard ones.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No tiers yet. Device agents use the model of the chat that starts them.
            </p>
          ) : (
            <ol className="space-y-2">
              {rows.map((row, index) => (
                <li
                  key={row.key}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 p-2"
                >
                  <span className="w-4 shrink-0 text-center text-muted-foreground text-xs tabular-nums">
                    {index + 1}
                  </span>
                  <div className="w-28 shrink-0">
                    <Input
                      size="sm"
                      aria-label={`Name of tier ${index + 1}`}
                      value={row.label}
                      onChange={(event) => change(row.key, { label: event.target.value })}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <ProviderModelPicker
                      environmentId={environmentId}
                      activeInstanceId={row.instanceId}
                      model={row.model}
                      lockedProvider={null}
                      instanceEntries={instanceEntries}
                      modelOptionsByInstance={getCustomModelOptionsByInstance(
                        settings,
                        providers,
                        row.instanceId,
                        row.model,
                      )}
                      isComposerOwned={false}
                      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                      onInstanceModelChange={(instanceId, model) =>
                        change(row.key, { instanceId, model, options: undefined })
                      }
                    />
                  </div>
                  <label className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
                    Attempts
                    <span className="w-14">
                      <Input
                        size="sm"
                        type="number"
                        min={1}
                        max={10}
                        value={String(row.maxAttempts)}
                        onChange={(event) => {
                          const value = Math.floor(Number(event.target.value));
                          if (value >= 1 && value <= 10) change(row.key, { maxAttempts: value });
                        }}
                      />
                    </span>
                  </label>
                  <span className="flex shrink-0 items-center">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Move ${row.label} up`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Move ${row.label} down`}
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDownIcon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Remove ${row.label}`}
                      onClick={() =>
                        setRows((current) => current.filter((other) => other.key !== row.key))
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={rows.length >= MAX_TIERS || instanceEntries.length === 0}
            onClick={add}
          >
            <PlusIcon />
            Add a tier
          </Button>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={props.onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {saving ? <Spinner /> : null}
            Save tiers
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
