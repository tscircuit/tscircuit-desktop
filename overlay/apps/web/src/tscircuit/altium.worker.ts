import { convertAltium } from "./convertAltium";

export type AltiumResult = ReturnType<typeof convertAltium> | { error: string };

self.onmessage = (event: MessageEvent<{ path: string; bytes: ArrayBuffer }>) => {
  let result: AltiumResult;
  try {
    result = convertAltium(event.data.path, event.data.bytes);
  } catch (error) {
    result = { error: error instanceof Error ? error.message : String(error) };
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- dedicated worker
  self.postMessage(result);
};
