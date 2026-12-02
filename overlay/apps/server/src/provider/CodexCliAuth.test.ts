import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it, expect } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import type * as Client from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import { makeCodexCliAuth } from "./CodexCliAuth.ts";

type AuthClient = Pick<
  Client.CodexAppServerClient["Service"],
  "request" | "handleServerNotification" | "awaitTermination"
>;

it.layer(NodeCrypto.layer)((it) => {
  it.effect.each(["browser", "device"] as const)(
    "finishes %s sign-in, ignores unrelated completions and refreshes models",
    (method) =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const changed = yield* Deferred.make<void>();
        let notify:
          | ((event: CodexSchema.V2AccountLoginCompletedNotification) => Effect.Effect<void>)
          | undefined;
        const client = {
          awaitTermination: Effect.never,
          handleServerNotification: (_name, handler) =>
            Effect.sync(() => {
              notify = handler as typeof notify;
            }),
          request: (name, input) =>
            Effect.sync(() => {
              calls.push(name);
              if (name === "account/login/start") {
                expect(input).toEqual({
                  type: method === "browser" ? "chatgpt" : "chatgptDeviceCode",
                });
                return method === "browser"
                  ? {
                      type: "chatgpt",
                      loginId: "login-1",
                      authUrl: "https://auth.openai.com/authorize",
                    }
                  : {
                      type: "chatgptDeviceCode",
                      loginId: "login-1",
                      verificationUrl: "https://auth.openai.com/codex/device",
                      userCode: "TEST-1234",
                    };
              }
              if (name === "account/read")
                return {
                  account: { type: "chatgpt", email: "test@example.com", planType: "plus" },
                  requiresOpenaiAuth: true,
                };
              return {};
            }),
        } as AuthClient;
        const auth = yield* makeCodexCliAuth({
          instanceId: ProviderInstanceId.make("codex"),
          credentialKey: "private-home",
          openClient: Effect.succeed(client),
          onChanged: Deferred.succeed(changed, undefined).pipe(Effect.asVoid),
        });
        const waitFor = (phase: ProviderAuthState["phase"]) =>
          auth.subscribe("owner").pipe(
            Stream.filter((state) => state.phase === phase),
            Stream.runHead,
            Effect.forkScoped,
          );
        const waiting = yield* waitFor("waiting");
        yield* auth.start("owner", Effect.void, method);
        const state = yield* Fiber.join(waiting);
        expect(state).toMatchObject({
          _tag: "Some",
          value: { interaction: { type: method === "browser" ? "browser" : "deviceCode" } },
        });
        const finished = yield* waitFor("succeeded");
        yield* notify!({ loginId: "unrelated", success: true, error: null });
        yield* notify!({ loginId: "login-1", success: true, error: null });
        yield* Deferred.await(changed);
        yield* Fiber.join(finished);
        expect(calls).toContain("account/read");
        expect(calls).toContain("account/login/cancel");
        expect(JSON.stringify(state)).not.toContain("refresh_token");
      }).pipe(Effect.scoped),
  );

  it.effect("cancels the pending login before another attempt can reuse it", () =>
    Effect.gen(function* () {
      const cancelled = yield* Deferred.make<void>();
      const client = {
        awaitTermination: Effect.never,
        handleServerNotification: () => Effect.void,
        request: (name) =>
          name === "account/login/cancel"
            ? Deferred.succeed(cancelled, undefined).pipe(Effect.as({ status: "canceled" }))
            : Effect.succeed({
                type: "chatgptDeviceCode",
                loginId: "pending-login",
                verificationUrl: "https://auth.openai.com/codex/device",
                userCode: "TEST-1234",
              }),
      } as AuthClient;
      const auth = yield* makeCodexCliAuth({
        instanceId: ProviderInstanceId.make("codex"),
        credentialKey: "private-home",
        openClient: Effect.succeed(client),
        onChanged: Effect.die("cancel must not refresh as signed in"),
      });
      const waiting = yield* auth.subscribe("owner").pipe(
        Stream.filter((state) => state.phase === "waiting"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const started = yield* auth.start("owner", Effect.void, "device");
      yield* Fiber.join(waiting);
      const result = yield* auth.cancel("owner", started.flowId!);
      expect(result.phase).toBe("cancelled");
      yield* Deferred.await(cancelled);
    }).pipe(Effect.scoped),
  );
  it.effect("signs out through the CLI and refreshes models after stopping shared sessions", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const client = {
        awaitTermination: Effect.never,
        handleServerNotification: () => Effect.void,
        request: (name: string) =>
          Effect.sync(() => {
            events.push(name);
            return {};
          }),
      } as AuthClient;
      const auth = yield* makeCodexCliAuth({
        instanceId: ProviderInstanceId.make("codex"),
        credentialKey: "private-home",
        openClient: Effect.succeed(client),
        onChanged: Effect.sync(() => {
          events.push("refresh");
        }),
      });
      yield* auth.logout(
        Effect.sync(() => {
          events.push("stop sessions");
        }),
      );
      expect(events).toEqual(["stop sessions", "account/logout", "refresh"]);
    }).pipe(Effect.scoped),
  );
});
