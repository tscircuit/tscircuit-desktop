import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";

export const makeCodexCliAuth = Effect.fn("makeCodexCliAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly credentialKey: string;
  readonly openClient: Effect.Effect<
    Pick<
      CodexClient.CodexAppServerClient["Service"],
      "request" | "handleServerNotification" | "awaitTermination"
    >,
    ProviderSetupError,
    Scope.Scope
  >;
  readonly onChanged: Effect.Effect<void>;
}) {
  const failure = (operation: string) =>
    new ProviderSetupError({
      instanceId: options.instanceId,
      operation,
      detail: "Codex could not complete sign-in. Try again or use device authorization.",
    });
  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: options.credentialKey },
    defaultMethodId: "device",
    timeoutMs: 15 * 60_000,
    methods: Effect.succeed([
      {
        id: "browser",
        name: "Browser on this computer",
        description: "Automatic callback when Codex runs on your computer.",
        type: "agent" as const,
      },
      {
        id: "device",
        name: "Device authorization",
        description: "For cloud and remote environments. No terminal needed.",
        type: "agent" as const,
      },
    ]),
    authenticate: Effect.fn("CodexCliAuth.authenticate")(function* (methodId, context) {
      const client = yield* options.openClient;
      const completed = yield* Queue.unbounded<CodexSchema.V2AccountLoginCompletedNotification>();
      yield* client
        .handleServerNotification("account/login/completed", (event) =>
          Queue.offer(completed, event).pipe(Effect.asVoid),
        )
        .pipe(Effect.mapError(() => failure("start")));
      const login = yield* client
        .request("account/login/start", {
          type: methodId === "browser" ? "chatgpt" : "chatgptDeviceCode",
        })
        .pipe(Effect.mapError(() => failure("start")));
      if (login.type !== "chatgpt" && login.type !== "chatgptDeviceCode")
        return yield* failure("start");
      yield* Effect.addFinalizer(() =>
        client.request("account/login/cancel", { loginId: login.loginId }).pipe(Effect.ignoreCause),
      );
      yield* context.setInteraction(
        login.type === "chatgpt"
          ? {
              type: "browser",
              id: context.flowId,
              url: login.authUrl,
              requiresConsent: false,
              acceptsCallback: false,
            }
          : {
              type: "deviceCode",
              id: context.flowId,
              url: login.verificationUrl,
              userCode: login.userCode,
            },
      );
      const result = yield* Effect.raceFirst(
        Queue.take(completed).pipe(
          Effect.repeat({ until: (event) => event.loginId === login.loginId }),
        ),
        client.awaitTermination.pipe(Effect.mapError(() => failure("complete"))),
      );
      if (!result.success) return yield* failure("complete");
      yield* context.verifying;
      const account = yield* client
        .request("account/read", { refreshToken: true })
        .pipe(Effect.mapError(() => failure("verify")));
      if (!account.account) return yield* failure("verify");
      yield* options.onChanged;
    }),
    logout: Effect.scoped(
      Effect.gen(function* () {
        const client = yield* options.openClient;
        yield* client
          .request("account/logout", undefined)
          .pipe(Effect.mapError(() => failure("logout")));
        yield* options.onChanged;
      }),
    ),
  });
});
