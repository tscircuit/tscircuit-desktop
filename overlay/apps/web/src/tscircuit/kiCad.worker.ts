import { convertKiCad, type KiCadInput } from "./convertKiCad";

export type KiCadResult = ReturnType<typeof convertKiCad> | { error: string };
self.onmessage = (event: MessageEvent<KiCadInput>) => {
  let result: KiCadResult;
  try {
    result = convertKiCad(event.data);
  } catch (error) {
    result = { error: error instanceof Error ? error.message : String(error) };
  }
  // Dedicated workers post directly to the creating page.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  self.postMessage(result);
};
