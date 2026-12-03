import {
  EllipsisIcon,
  HandIcon,
  MoveIcon,
  Redo2Icon,
  RotateCwIcon,
  ScanIcon,
  SendIcon,
  SquareDashedMousePointerIcon,
  Undo2Icon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";

const modes = [
  { id: "select", label: "Select", shortcut: "B", Icon: SquareDashedMousePointerIcon },
  { id: "pan", label: "Pan", shortcut: "Q", Icon: HandIcon },
  { id: "move", label: "Move", shortcut: "W", Icon: MoveIcon },
  { id: "rotate", label: "Rotate", shortcut: "E", Icon: RotateCwIcon },
  { id: "outline", label: "Edit board outline", Icon: ScanIcon },
] as const;

export type PlacementMode = (typeof modes)[number]["id"];

export interface PlacementControls {
  ready: boolean;
  mode: PlacementMode;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
}

const moreTools = [
  [
    { id: "frame-selection", label: "Frame selected", needsSelection: true },
    { id: "fit", label: "Frame all" },
    { id: "part-search", label: "Find component" },
    { id: "select-all", label: "Select all on this side" },
    { id: "select-none", label: "Clear selection", needsSelection: true },
  ],
  [
    { id: "pivot", label: "Toggle handle position" },
    { id: "precision", label: "Transform…", needsSelection: true },
    { id: "rotate-selection", label: "Rotate by angle…", needsSelection: true },
    { id: "flip-selection", label: "Flip board side", needsSelection: true },
    { id: "design-board-size", label: "Edit board…" },
    { id: "design-reset", label: "Reset preview" },
    { id: "help", label: "Controls and shortcuts" },
  ],
] as const;

export function PlacementToolbar({
  controls,
  canSend,
  copyOnly,
  runTool,
  sendPrompt,
}: {
  controls: PlacementControls;
  canSend: boolean;
  copyOnly: boolean;
  runTool: (control: string) => void;
  sendPrompt: () => void;
}) {
  // Let the menu finish handling the click before the editor takes focus.
  const runMenuTool = (id: string) => queueMicrotask(() => runTool(id));

  return (
    <div
      role="group"
      aria-label="Placement tools"
      className="flex h-9 shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2"
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Undo"
          title="Undo"
          disabled={!controls.canUndo}
          onClick={() => runTool("undo")}
        >
          <Undo2Icon aria-hidden />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Redo"
          title="Redo"
          disabled={!controls.canRedo}
          onClick={() => runTool("redo")}
        >
          <Redo2Icon aria-hidden />
        </Button>
        <span aria-hidden className="mx-1 h-4 shrink-0 border-border border-l" />
        {modes.map(({ id, label, Icon, ...mode }) => (
          <Button
            key={id}
            size="icon-xs"
            variant={controls.mode === id ? "secondary" : "ghost"}
            aria-label={label}
            aria-pressed={controls.mode === id}
            title={"shortcut" in mode ? `${label} (${mode.shortcut})` : label}
            disabled={!controls.ready}
            onClick={() => runTool(id === "select" ? id : `design-mode-${id}`)}
          >
            <Icon aria-hidden />
          </Button>
        ))}
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="More placement tools"
                title="More placement tools"
                disabled={!controls.ready}
              >
                <EllipsisIcon aria-hidden />
              </Button>
            }
          />
          <MenuPopup side="bottom" align="start">
            {moreTools[0].map((tool) => (
              <MenuItem
                key={tool.id}
                disabled={"needsSelection" in tool && !controls.hasSelection}
                onClick={() => runMenuTool(tool.id)}
              >
                {tool.label}
              </MenuItem>
            ))}
            <MenuSeparator />
            {moreTools[1].map((tool) => (
              <MenuItem
                key={tool.id}
                disabled={"needsSelection" in tool && !controls.hasSelection}
                onClick={() => runMenuTool(tool.id)}
              >
                {tool.label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      </div>
      <Button
        size="xs"
        variant="outline"
        disabled={!canSend}
        title={copyOnly ? "Copy placement prompt" : "Add the prompt to the chat draft"}
        onClick={sendPrompt}
      >
        <SendIcon aria-hidden />
        Send prompt
      </Button>
    </div>
  );
}
