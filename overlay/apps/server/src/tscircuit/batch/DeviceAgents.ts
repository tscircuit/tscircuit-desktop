/**
 * tscircuit batch: runs a device's agent as a thread of its own under the chat that asked for
 * it. The thread is a child of the chat, so thread lists show the one chat and not its hundreds
 * of devices, while each device's work can still be opened, read and steered.
 */
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { activityOf } from "./agentActivity.ts";

const SUMMARY_MAX_LENGTH = 400;
/** One wait on a run. A longer turn is waited on again, until the turn's own time limit. */
const WAIT_SLICE = Duration.minutes(10);
/** How many of a thread's newest items are looked through for a turn's latest sign of work. */
const ACTIVITY_WINDOW = 6;

export class DeviceAgentError extends Schema.TaggedError<DeviceAgentError>()("DeviceAgentError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The chat device agents work for. */
export interface AgentChat {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
}

export interface AgentTurn {
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

export interface AgentTurnResult {
  readonly status: "completed" | "failed" | "stopped" | "timed-out";
  /** The last thing the agent said in the turn, or why the turn failed. */
  readonly summary: string | null;
}

export class DeviceAgents extends Context.Service<
  DeviceAgents,
  {
    /** Null when the chat is gone or archived. */
    readonly describeChat: (threadId: ThreadId) => Effect.Effect<AgentChat | null>;
    /** Makes a thread under the chat and starts the agent's first turn in it. */
    readonly start: (input: {
      readonly chat: AgentChat;
      readonly title: string;
      readonly prompt: string;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<AgentTurn, DeviceAgentError>;
    /** Starts another turn in a device's thread, with what its last one left wrong. */
    readonly followUp: (input: {
      readonly chat: AgentChat;
      readonly threadId: ThreadId;
      readonly prompt: string;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<AgentTurn, DeviceAgentError>;
    /** Completes when the turn has ended, or was stopped for taking longer than `timeout`. */
    readonly awaitTurn: (input: {
      readonly chat: AgentChat;
      readonly turn: AgentTurn;
      readonly timeout: Duration.Duration;
    }) => Effect.Effect<AgentTurnResult>;
    /** What the agent is doing in a turn still going on, in a line. Null when it shows nothing yet. */
    readonly activity: (turn: AgentTurn) => Effect.Effect<string | null>;
    readonly stop: (input: {
      readonly chat: AgentChat;
      readonly threadId: ThreadId;
    }) => Effect.Effect<void>;
    /**
     * Lets go of the provider process a device's thread holds, unless a turn is in flight there.
     * The thread stays, and its agent comes back when the thread is sent another message.
     */
    readonly release: (input: { readonly threadId: ThreadId }) => Effect.Effect<void>;
    /** Tells the chat's agent something, as a message that starts its next turn. */
    readonly notifyChat: (input: {
      readonly chat: AgentChat;
      readonly text: string;
      readonly summary: string;
      readonly outcome: "completed" | "failed" | "cancelled";
    }) => Effect.Effect<void>;
  }
>()("t3/tscircuit/batch/DeviceAgents") {}

const clampText = (text: string) =>
  text.length <= SUMMARY_MAX_LENGTH ? text : `${text.slice(0, SUMMARY_MAX_LENGTH - 1)}…`;

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;

  const failed = (message: string) => (cause: unknown) => new DeviceAgentError({ message, cause });

  const describeChat: DeviceAgents["Service"]["describeChat"] = Effect.fn(
    "DeviceAgents.describeChat",
  )(function* (threadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return null;
    return {
      threadId: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      modelSelection: shell.modelSelection,
    };
  });

  const send = Effect.fn("DeviceAgents.send")(function* (input: {
    readonly chat: AgentChat;
    readonly threadId: ThreadId;
    readonly prompt: string;
    readonly modelSelection: ModelSelection;
  }) {
    const uuid = yield* random.uuidV4();
    const sent = yield* threads
      .sendToThread({
        projectId: input.chat.projectId,
        commandId: CommandId.make(`server:batch:send:${uuid}`),
        threadId: input.threadId,
        messageId: MessageId.make(`message:batch:${uuid}`),
        senderThreadId: input.chat.threadId,
        text: input.prompt,
        attachments: [],
        modelSelection: input.modelSelection,
        mode: "queue",
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("The device's agent could not be started.")));
    return { threadId: input.threadId, runId: sent.run.id };
  });

  const start: DeviceAgents["Service"]["start"] = Effect.fn("DeviceAgents.start")(
    function* (input) {
      const parent = yield* threads
        .getThreadShell(input.chat.threadId)
        .pipe(Effect.mapError(failed("The chat this work is for could not be read.")));
      if (parent === null) {
        return yield* new DeviceAgentError({ message: "The chat this work is for is gone." });
      }
      const uuid = yield* random.uuidV4();
      const threadId = ThreadId.make(`thread:batch:${uuid}`);
      yield* threads
        .dispatch({
          type: "thread.create",
          createdBy: "agent",
          creationSource: "server",
          commandId: CommandId.make(`server:batch:create:${uuid}`),
          threadId,
          projectId: parent.projectId,
          title: input.title,
          modelSelection: input.modelSelection,
          // A device's agent may do what its chat may, and never plans instead of working.
          runtimeMode: parent.runtimeMode,
          interactionMode: "default",
          branch: parent.branch,
          worktreePath: parent.worktreePath,
          childOfThreadId: parent.id,
          ...(parent.linkOrigin === undefined ? {} : { linkOrigin: parent.linkOrigin }),
        })
        .pipe(Effect.mapError(failed("A thread for the device's agent could not be made.")));
      return yield* send({ ...input, threadId });
    },
  );

  const lastWords = Effect.fn("DeviceAgents.lastWords")(function* (turn: AgentTurn) {
    const records = yield* threads
      .getThreadRecords(turn.threadId, ["messages"], { messageRoles: ["assistant"] })
      .pipe(Effect.orElseSucceed(() => null));
    const text = records?.messages
      .filter((message) => message.runId === turn.runId && message.text.trim() !== "")
      .at(-1)
      ?.text.trim();
    return text === undefined ? null : clampText(text.split("\n").filter(Boolean).at(-1) ?? text);
  });

  // Reads the end of the thread only, so a long turn costs no more to look at than a short one.
  const activity: DeviceAgents["Service"]["activity"] = Effect.fn("DeviceAgents.activity")(
    function* (turn) {
      const page = yield* threads.getTimelinePage(turn.threadId, {
        beforePosition: Number.POSITIVE_INFINITY,
        limit: ACTIVITY_WINDOW,
        view: "activity",
      });
      for (const { item } of [...page.items].reverse()) {
        if (item.runId !== turn.runId) continue;
        if (item.type === "assistant_message" && item.text.trim() === "") {
          const records = yield* threads.getThreadRecords(turn.threadId, ["messages"], {
            messageIds: [item.messageId],
          });
          const said = activityOf(item, records.messages[0]?.text);
          if (said !== null) return said;
          continue;
        }
        const line = activityOf(item);
        if (line !== null) return line;
      }
      return null;
    },
    Effect.orElseSucceed(() => null),
  );

  const stop: DeviceAgents["Service"]["stop"] = Effect.fn("DeviceAgents.stop")(function* (input) {
    const uuid = yield* random.uuidV4();
    yield* threads
      .interruptThread({
        projectId: input.chat.projectId,
        commandId: CommandId.make(`server:batch:stop:${uuid}`),
        threadId: input.threadId,
        reason: "Stopped from the Devices tab.",
      })
      .pipe(Effect.ignore);
  });

  // An idle process is otherwise kept for half an hour, and some providers run one a thread: a
  // few hundred devices would leave dozens of them behind.
  const release: DeviceAgents["Service"]["release"] = Effect.fn("DeviceAgents.release")(
    function* ({ threadId }) {
      const records = yield* threads.getThreadRecords(threadId, ["runs", "providerSessions"]);
      // A turn still to end here is not the batch's: somebody is steering this device themselves.
      if (!records.runs.every((run) => ThreadManagementService.isTerminalRunStatus(run.status))) {
        return;
      }
      for (const session of records.providerSessions) {
        const uuid = yield* random.uuidV4();
        yield* threads.dispatch({
          type: "provider-session.detach",
          commandId: CommandId.make(`server:batch:release:${uuid}`),
          threadId,
          providerSessionId: session.id,
          reason: "The device's agent finished.",
        });
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  const awaitTurn: DeviceAgents["Service"]["awaitTurn"] = Effect.fn("DeviceAgents.awaitTurn")(
    function* ({ chat, turn, timeout }) {
      const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(timeout);
      for (;;) {
        const remaining = deadline - (yield* Clock.currentTimeMillis);
        if (remaining <= 0) {
          yield* stop({ chat, threadId: turn.threadId });
          return {
            status: "timed-out",
            summary: `Stopped after ${Duration.format(timeout)} without finishing.`,
          } as const;
        }
        const waited = yield* threads
          .waitForThread({
            projectId: chat.projectId,
            threadId: turn.threadId,
            runId: turn.runId,
            timeoutMs: Math.min(remaining, Duration.toMillis(WAIT_SLICE)),
          })
          .pipe(Effect.result);
        if (waited._tag === "Failure") {
          return { status: "failed", summary: "The agent's thread could not be read." } as const;
        }
        if (waited.success.timedOut) continue;
        const run = waited.success.run;
        if (run?.status === "completed") {
          return { status: "completed", summary: yield* lastWords(turn) } as const;
        }
        if (run?.status === "interrupted" || run?.status === "cancelled") {
          return { status: "stopped", summary: null } as const;
        }
        return {
          status: "failed",
          summary: "The agent's turn ended with an error. Its thread has the details.",
        } as const;
      }
    },
  );

  const notifyChat: DeviceAgents["Service"]["notifyChat"] = Effect.fn("DeviceAgents.notifyChat")(
    function* (input) {
      const uuid = yield* random.uuidV4();
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:batch:notify:${uuid}`),
          threadId: input.chat.threadId,
          messageId: MessageId.make(`message:batch:notify:${uuid}`),
          text: input.text,
          notification: {
            source: { kind: "background_task" },
            outcome: input.outcome,
            summary: input.summary,
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.ignoreCause({ log: true }));
    },
  );

  return DeviceAgents.of({
    describeChat,
    start,
    followUp: send,
    awaitTurn,
    activity,
    stop,
    release,
    notifyChat,
  });
});

export const layer = Layer.effect(DeviceAgents, make);
