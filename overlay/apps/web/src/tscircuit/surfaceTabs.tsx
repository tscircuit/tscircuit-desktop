import { m } from "~/i18n/messages";
import { msg } from "gt-react";
import { CircuitBoard, ShoppingCart } from "lucide-react";

export function CircuitTabIcon() {
  return <CircuitBoard className="size-3 shrink-0" />;
}

export function OrderTabIcon() {
  return <ShoppingCart className="size-3 shrink-0" />;
}

/**
 * The tscircuit entries for the right panel's add-tab menus. Returns nothing
 * where the panel has no thread to open them for.
 */
export function tscircuitSurfaceActions(
  onAddTab:
    | ((kind: "circuit" | "order" | "circuithub" | "circuithub-estimate") => void)
    | undefined,
) {
  if (!onAddTab) return [];
  return [
    {
      label: msg("Circuit"),
      description: msg("Preview the project's tscircuit board."),
      icon: CircuitBoard,
      shortcut: "C",
      available: true,
      disabledReason: "",
      onClick: () => onAddTab("circuit"),
    },
    {
      label: msg("Order"),
      description: msg("Get the files to have the board made."),
      icon: ShoppingCart,
      shortcut: "O",
      available: true,
      disabledReason: "",
      onClick: () => onAddTab("order"),
    },
    {
      label: m(msg("CircuitHub estimate")),
      description: m(msg("Compare estimated manufacturing costs.")),
      icon: ShoppingCart,
      shortcut: "",
      available: true,
      disabledReason: "",
      onClick: () => onAddTab("circuithub-estimate"),
    },
    {
      label: "CircuitHub",
      description: msg("Compare manufacturing quotes for this board."),
      icon: ShoppingCart,
      shortcut: "",
      available: true,
      disabledReason: "",
      onClick: () => onAddTab("circuithub"),
    },
  ];
}
