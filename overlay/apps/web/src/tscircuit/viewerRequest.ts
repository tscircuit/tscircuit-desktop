import { randomUUID } from "~/lib/utils";

/** Sends a request to one viewer frame and waits for its matching reply. */
export function requestViewerFrame<Response>(input: {
  readonly viewer: Window;
  readonly targetOrigin: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly message: (requestId: string) => object;
  readonly parse: (data: unknown, requestId: string) => Response | null;
}): Promise<Response> {
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    input.signal?.throwIfAborted();
    const finish = (settle: () => void) => {
      window.removeEventListener("message", onMessage);
      input.signal?.removeEventListener("abort", abort);
      window.clearTimeout(timeout);
      settle();
    };
    const onMessage = (event: MessageEvent) => {
      // In the browser preview the sandboxed frame has an opaque origin.
      if (event.source !== input.viewer) return;
      const response = input.parse(event.data, requestId);
      if (response !== null) finish(() => resolve(response));
    };
    const abort = () => finish(() => reject(input.signal?.reason));
    const timeout = window.setTimeout(
      () => finish(() => reject(new Error("The circuit viewer took too long to answer."))),
      input.timeoutMs,
    );
    window.addEventListener("message", onMessage);
    input.signal?.addEventListener("abort", abort, { once: true });
    try {
      input.viewer.postMessage(input.message(requestId), input.targetOrigin);
    } catch (error) {
      finish(() => reject(error));
    }
  });
}
