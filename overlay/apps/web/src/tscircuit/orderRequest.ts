import { m } from "~/i18n/messages";
import { msg } from "gt-react";
/**
 * tscircuit desktop: how the Order pane asks the viewer frame for something
 * made from the circuit it last rendered (public/tscircuit-viewer/frame.html).
 */
import { requestViewerFrame } from "./viewerRequest";

const REQUEST_TYPE = "get_order_output";
const RESPONSE_TYPE = "order_output";

export type OrderRequestKind =
  | "gerbers"
  | "bom"
  | "pick_and_place"
  | "kicad_project"
  | "jlcpcb_quote"
  | "circuithub_estimate"
  | "circuithub_project";

export interface OrderRequest {
  readonly kind: OrderRequestKind;
  /** Names the files of a KiCad project. */
  readonly projectName: string;
  /** A build's Circuit JSON to work from. Without it the viewer uses the circuit it last ran. */
  readonly circuitJsonText: string | null;
}

/** What the frame made. The frame runs project code, so each reader checks what it takes from this. */
export type OrderResponsePayload = Readonly<Record<string, unknown>>;

type OrderResponse =
  | { readonly ok: true; readonly payload: OrderResponsePayload }
  | { readonly ok: false; readonly message: string };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const orderRequestMessage = (requestId: string, request: OrderRequest) => ({
  tscircuit_desktop_type: REQUEST_TYPE,
  request_id: requestId,
  kind: request.kind,
  project_name: request.projectName,
  ...(request.circuitJsonText === null ? {} : { circuit_json_text: request.circuitJsonText }),
});

/** Null for a message that is not the answer to `requestId`. */
export function parseOrderResponse(data: unknown, requestId: string): OrderResponse | null {
  if (
    !isRecord(data) ||
    data.tscircuit_desktop_type !== RESPONSE_TYPE ||
    data.request_id !== requestId
  ) {
    return null;
  }
  if (data.ok === true) return { ok: true, payload: data };
  return {
    ok: false,
    message: typeof data.error_message === "string" ? data.error_message : m(msg("Unknown error")),
  };
}

export async function requestFromViewer(input: {
  readonly viewer: Window;
  readonly targetOrigin: string;
  readonly request: OrderRequest;
  readonly timeoutMs: number;
}): Promise<OrderResponsePayload> {
  const response = await requestViewerFrame({
    viewer: input.viewer,
    targetOrigin: input.targetOrigin,
    timeoutMs: input.timeoutMs,
    message: (requestId) => orderRequestMessage(requestId, input.request),
    parse: parseOrderResponse,
  });
  if (!response.ok) throw new Error(response.message);
  return response.payload;
}
