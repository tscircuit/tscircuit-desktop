/**
 * tscircuit batch: what an agent is doing right now, as one line. A person watching many agents
 * at once reads a line each, not their threads.
 */
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

const ACTIVITY_MAX_LENGTH = 160;

const clamp = (text: string) =>
  text.length <= ACTIVITY_MAX_LENGTH ? text : `${text.slice(0, ACTIVITY_MAX_LENGTH - 1)}…`;

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replaceAll(/[`*_#>]+/gu, "").trim())
    .filter((line) => line !== "");

/**
 * The line a turn item gives. Null for an item that says nothing of what the agent is doing,
 * such as the message that started its turn. `messageText` stands in for a message's own text,
 * which a timeline row may leave to the message.
 */
export const activityOf = (
  item: OrchestrationV2TurnItem,
  messageText?: string | undefined,
): string | null => {
  switch (item.type) {
    case "assistant_message": {
      const said = lines(messageText ?? item.text).at(-1);
      return said === undefined ? null : clamp(said);
    }
    case "reasoning": {
      const thought = lines(item.text).at(-1);
      return thought === undefined ? "Thinking" : clamp(thought);
    }
    case "command_execution": {
      const command = lines(item.input).at(0);
      return command === undefined ? item.title : clamp(`Running ${command}`);
    }
    case "file_change":
      return clamp(`Editing ${item.fileName}`);
    case "user_message":
    case "notification":
    case "checkpoint":
      return null;
    default:
      return item.title === null || item.title.trim() === "" ? null : clamp(item.title.trim());
  }
};
