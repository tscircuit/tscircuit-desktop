import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { activityOf } from "../../../src/tscircuit/batch/agentActivity.ts";

const item = (fields: Record<string, unknown>) =>
  ({ title: null, ...fields }) as unknown as OrchestrationV2TurnItem;

describe("what an agent is doing, in a line", () => {
  it.each([
    [
      "a message's last line, without its markdown",
      item({ type: "assistant_message", text: "Narrowed the board.\n\n**Building** `ldo.circuit.tsx` now." }),
      undefined,
      "Building ldo.circuit.tsx now.",
    ],
    [
      "a message whose text the row leaves to the message",
      item({ type: "assistant_message", text: "" }),
      "Moving J1 inside the outline.",
      "Moving J1 inside the outline.",
    ],
    [
      "a command, by its first line",
      item({ type: "command_execution", input: "tsci build devices/ldo/ldo.circuit.tsx\n# then check" }),
      undefined,
      "Running tsci build devices/ldo/ldo.circuit.tsx",
    ],
    [
      "an edit, by its file",
      item({ type: "file_change", fileName: "devices/ldo/ldo.circuit.tsx" }),
      undefined,
      "Editing devices/ldo/ldo.circuit.tsx",
    ],
    ["any other work, by its title", item({ type: "web_search", title: "Searched for LDO footprints" }), undefined, "Searched for LDO footprints"],
    ["nothing for the message that started the turn", item({ type: "user_message", text: "Fix it." }), undefined, null],
    ["nothing for a message with no words yet", item({ type: "assistant_message", text: " \n" }), undefined, null],
  ])("%s", (_name, turnItem, messageText, line) => {
    expect(activityOf(turnItem, messageText)).toBe(line);
  });

  it("cuts a long line short", () => {
    const line = activityOf(item({ type: "assistant_message", text: "x".repeat(400) }));
    expect(line).toHaveLength(160);
    expect(line?.endsWith("…")).toBe(true);
  });
});
