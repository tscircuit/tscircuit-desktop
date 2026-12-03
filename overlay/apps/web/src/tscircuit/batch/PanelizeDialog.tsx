import type { BatchCommand, BatchDevice, BatchPanelMethod } from "@t3tools/contracts";
import { useState } from "react";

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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";

import { BatchField } from "./BatchField";
import { formatBoardSize, slugOf } from "./devices.logic";

export type PanelRequest = Omit<Extract<BatchCommand, { kind: "savePanel" }>, "kind">;

const METHOD_LABEL: Record<BatchPanelMethod, string> = {
  "tab-routing": "Routed, with break-off tabs",
  outline_routing: "Routed outlines, no tabs",
  none: "No cuts",
};

/** Why a device cannot go on a panel yet. Null when it can. */
const cannotPlace = (device: BatchDevice): string | null => {
  if (device.planned) return "Not designed yet";
  if (device.build.board === null) return "Build it first";
  return null;
};

const wholeNumber = (text: string, fallback: number, maximum: number) => {
  const value = Math.floor(Number(text));
  return Number.isFinite(value) && value >= 0 ? Math.min(maximum, value) : fallback;
};

const millimetres = (text: string, fallback: number) => {
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 2000 ? value : fallback;
};

/**
 * Lays the picked devices out on panels. The server packs as many panels as the boards need, so
 * all a person says here is how many of each and how large a panel may be.
 */
export function PanelizeDialog(props: {
  readonly devices: ReadonlyArray<BatchDevice>;
  readonly takenNames: ReadonlySet<string>;
  readonly onClose: () => void;
  /** Resolves true once the panels were written, which closes the dialog. */
  readonly onSave: (request: PanelRequest) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("Panel");
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});
  const [size, setSize] = useState({ width: "100", height: "100", gap: "4", edge: "5" });
  const [method, setMethod] = useState<BatchPanelMethod>("tab-routing");
  const [saving, setSaving] = useState(false);

  const countOf = (device: BatchDevice) => counts[device.id] ?? device.quantity ?? 1;
  const placeable = props.devices.filter((device) => cannotPlace(device) === null);
  const items = placeable
    .map((device) => ({ deviceId: device.id, count: countOf(device) }))
    .filter((item) => item.count > 0);
  const boards = items.reduce((total, item) => total + item.count, 0);
  const slug = slugOf(title);
  const replaces = props.takenNames.has(slug);

  const save = async () => {
    setSaving(true);
    const saved = await props.onSave({
      slug,
      title: title.trim(),
      items,
      maxWidthMm: millimetres(size.width, 100),
      maxHeightMm: millimetres(size.height, 100),
      gapMm: millimetres(size.gap, 4),
      edgeMm: millimetres(size.edge, 5),
      method,
    });
    setSaving(false);
    if (saved) props.onClose();
  };

  const sizeInput = (field: keyof typeof size, label: string) => (
    <BatchField label={label} htmlFor={`panel-${field}`}>
      <Input
        id={`panel-${field}`}
        size="sm"
        type="number"
        min={0}
        inputMode="decimal"
        value={size[field]}
        onChange={(event) => setSize((current) => ({ ...current, [field]: event.target.value }))}
      />
    </BatchField>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Lay out a panel</DialogTitle>
          <DialogDescription>
            The boards are packed onto as many panels as their sizes need, and each panel is built
            like any other board.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <BatchField
            label="Name"
            htmlFor="panel-name"
            {...(slug === ""
              ? {}
              : { hint: replaces ? `Replaces panels/${slug}` : `panels/${slug}.circuit.tsx` })}
          >
            <Input
              id="panel-name"
              size="sm"
              autoFocus
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </BatchField>

          <div className="grid grid-cols-4 gap-3">
            {sizeInput("width", "Max width, mm")}
            {sizeInput("height", "Max height, mm")}
            {sizeInput("gap", "Between boards")}
            {sizeInput("edge", "Frame")}
          </div>

          <BatchField label="Boards are separated by">
            <Select
              value={method}
              onValueChange={(value) => {
                if (value === "tab-routing" || value === "outline_routing" || value === "none") {
                  setMethod(value);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full" aria-label="How boards are separated">
                <SelectValue>{(value: BatchPanelMethod) => METHOD_LABEL[value]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(Object.keys(METHOD_LABEL) as BatchPanelMethod[]).map((option) => (
                  <SelectItem key={option} value={option}>
                    {METHOD_LABEL[option]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </BatchField>

          <BatchField
            label="Copies of each"
            hint={`${boards} ${boards === 1 ? "board" : "boards"}`}
          >
            <ul className="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-md border border-border/70">
              {props.devices.map((device) => {
                const blocked = cannotPlace(device);
                return (
                  <li key={device.id} className="flex items-center gap-3 px-2.5 py-1.5 text-sm">
                    <span className="min-w-0 flex-1 truncate">{device.name}</span>
                    <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                      {blocked ??
                        (device.build.board === null ? "" : formatBoardSize(device.build.board))}
                    </span>
                    <div className="w-16 shrink-0">
                      <Input
                        size="compact"
                        type="number"
                        min={0}
                        max={500}
                        aria-label={`Copies of ${device.name}`}
                        disabled={blocked !== null}
                        value={blocked === null ? String(countOf(device)) : "0"}
                        onChange={(event) =>
                          setCounts((current) => ({
                            ...current,
                            [device.id]: wholeNumber(event.target.value, 0, 500),
                          }))
                        }
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </BatchField>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={props.onClose}>
            Cancel
          </Button>
          <Button disabled={saving || slug === "" || boards === 0} onClick={() => void save()}>
            {saving ? <Spinner /> : null}
            Lay out {boards} {boards === 1 ? "board" : "boards"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
