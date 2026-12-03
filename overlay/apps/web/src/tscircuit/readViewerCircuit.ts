import { isRecord } from "./orderRequest";
import { requestViewerFrame } from "./viewerRequest";

export async function readViewerCircuit(
  viewer: Window,
  targetOrigin: string,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await requestViewerFrame({
    viewer,
    targetOrigin,
    timeoutMs: 10_000,
    signal,
    message: (requestId) => ({ tscircuit_desktop_type: "get_circuit_json", request_id: requestId }),
    parse: (data, requestId) =>
      isRecord(data) &&
      data.tscircuit_desktop_type === "circuit_json" &&
      data.request_id === requestId
        ? data
        : null,
  });
  if (response.ok !== true) {
    throw new Error(
      typeof response.error_message === "string"
        ? response.error_message
        : "The circuit viewer could not read this board.",
    );
  }
  return response.circuit_json;
}
