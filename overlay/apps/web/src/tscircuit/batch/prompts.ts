/**
 * tscircuit batch: the requests the Devices tab writes into the prompt. A person reads and edits
 * them before sending, so each one says what it is asking for in plain words.
 */
import type { BatchDevice, BatchRule } from "@t3tools/contracts";

/** More devices than this are named by count; their paths would bury the request. */
const MAX_LISTED = 40;

export const planBatchPrompt = [
  "Plan a batch of devices for this project.",
  "",
  "What I want made: ",
  "",
  "For each device, create it with a short brief (what it does, its interfaces, board size and anything it must share with the others). Do not design the boards yet: show me the list first.",
].join("\n");

/** Asks the chat's agent to write the script that tests boards against a rule. */
export const ruleCheckPrompt = (rule: Pick<BatchRule, "id" | "title" | "requirement">): string =>
  [
    `Write the check for the rule "${rule.title}" (rules/${rule.id}/check.ts) and save it with batch_save_rule.`,
    "",
    `The rule: ${rule.requirement}`,
    "",
    "Look at a built device's circuit.json first so the check reads the right elements, then tell me which devices fail it.",
  ].join("\n");

const listed = (devices: ReadonlyArray<BatchDevice>): string =>
  devices
    .slice(0, MAX_LISTED)
    .map((device) => `- ${device.id}`)
    .join("\n") +
  (devices.length > MAX_LISTED ? `\n- and ${devices.length - MAX_LISTED} more` : "");

/** Names the devices picked in the tab, for a request the person finishes writing. */
export const selectedDevicesPrompt = (devices: ReadonlyArray<BatchDevice>): string =>
  devices.length === 1
    ? `For the device ${devices[0]?.id ?? ""}: `
    : `For these ${devices.length} devices:\n${listed(devices)}\n\n`;
