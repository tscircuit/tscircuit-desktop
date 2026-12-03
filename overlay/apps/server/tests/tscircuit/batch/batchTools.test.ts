import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as McpHttpServer from "../../../src/mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../../../src/mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../../src/mcp/McpSessionRegistry.ts";
import * as ThreadManagementService from "../../../src/orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../src/project/ProjectService.ts";
import * as ServerSettings from "../../../src/serverSettings.ts";
import * as Batch from "../../../src/tscircuit/batch/Batch.ts";
import * as BatchCallers from "../../../src/tscircuit/batch/BatchCallers.ts";

const scopeFor = (
  thread: string,
  subagent = false,
): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("environment-test"),
  requestNamespace: `session-${thread}`,
  thread: {
    threadId: ThreadId.make(thread),
    providerSessionId: `session-${thread}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
    subagent,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** Each token is one agent's: the chat of a batch project, a device's agent there, and a chat elsewhere. */
const callers: Record<string, McpInvocationContext.McpThreadInvocationScope> = {
  batchChatToken: scopeFor("thread-batch-chat"),
  deviceAgentToken: scopeFor("thread-batch-device", true),
  ordinaryChatToken: scopeFor("thread-ordinary"),
};

const layerServer = McpHttpServer.layerMcpTransport(McpHttpServer.layerBatchToolkit).pipe(
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(McpSessionRegistry.McpSessionRegistry)({
        resolve: (presented) => Effect.succeed(callers[presented]),
      }),
      Layer.mock(BatchCallers.BatchCallers)({
        isBatchThread: (threadId) => Effect.succeed(threadId.startsWith("thread-batch")),
      }),
      Layer.mock(Batch.Batch)({}),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(ProjectService.ProjectService)({}),
    ),
  ),
);

const toolsListedTo = (token: string) =>
  Effect.gen(function* () {
    const httpClient = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
    );
    const response = yield* httpClient.post("/mcp", {
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-method": "tools/list",
        "mcp-protocol-version": "2026-07-28",
      },
      body: HttpBody.text(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "mcp-test", version: "1.0.0" },
            },
          },
        }),
        "application/json",
      ),
    });
    const body = (yield* response.json) as {
      readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
    };
    return body.result.tools.map((tool) => tool.name).toSorted();
  });

it.effect(
  "lists the batch tools in a batch project only, and the ones that run it to its chat",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* HttpRouter.serve(layerServer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );

        assert.deepEqual(yield* toolsListedTo("batchChatToken"), [
          "batch_build",
          "batch_create_devices",
          "batch_devices",
          "batch_dispatch",
          "batch_panelize",
          "batch_save_rule",
          "batch_stop",
        ]);
        assert.deepEqual(yield* toolsListedTo("deviceAgentToken"), [
          "batch_build",
          "batch_devices",
        ]);
        assert.deepEqual(yield* toolsListedTo("ordinaryChatToken"), []);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
