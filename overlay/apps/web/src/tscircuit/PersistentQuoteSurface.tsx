import type { ReactNode } from "react";
import type { RightPanelSurface } from "../rightPanelStore";

/** Keep the live circuit, quotes and placement drafts alive when another panel tab is selected. */
export function PersistentQuoteSurface(props: {
  readonly surface: RightPanelSurface | null;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly scopeKey: string;
  readonly visible: boolean;
  readonly children: (surface: RightPanelSurface, visible: boolean) => ReactNode;
}) {
  const retained = props.surfaces.filter(
    (surface) =>
      surface.kind === "circuit" ||
      surface.kind === "circuithub" ||
      surface.kind === "circuithub-estimate" ||
      surface.kind === "placement",
  );
  const active = props.surface;
  const rendered =
    active !== null && !retained.some((surface) => surface.id === active.id)
      ? [...retained, active]
      : retained;

  return rendered.map((surface) => {
    const selected = surface.id === active?.id;
    return (
      <div
        key={`${props.scopeKey}:${surface.id}`}
        className={selected ? "flex min-h-0 flex-1 flex-col" : "hidden"}
        hidden={!selected}
      >
        {props.children(surface, props.visible && selected)}
      </div>
    );
  });
}
