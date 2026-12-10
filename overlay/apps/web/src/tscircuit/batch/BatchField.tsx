import type { ReactNode } from "react";

import { Label } from "~/components/ui/label";

/** A labelled control in one of the Devices tab's dialogs. */
export function BatchField(props: {
  readonly label: string;
  readonly hint?: string;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={props.htmlFor}>
        <span>{props.label}</span>
        {props.hint ? (
          <span className="ms-3 font-normal text-2xs text-muted-foreground">{props.hint}</span>
        ) : null}
      </Label>
      {props.children}
    </div>
  );
}
