import type {
  AuthSessionId,
  CircuithubBrowserRequest,
  CircuithubBrowserResponse,
} from "@t3tools/contracts";
import { createCircuithubService } from "@t3tools/shared/circuithub/service";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export class CircuithubBrowserError extends Schema.TaggedError<CircuithubBrowserError>()(
  "CircuithubBrowserError",
  { cause: Schema.Defect() },
) {}
interface LoginContext {
  readonly callbackUri: string;
  readonly returnTo: string;
}
export class CircuithubBrowser extends Context.Service<
  CircuithubBrowser,
  {
    readonly request: (
      sessionId: AuthSessionId,
      request: CircuithubBrowserRequest,
      context?: LoginContext,
    ) => Effect.Effect<CircuithubBrowserResponse, CircuithubBrowserError>;
    readonly callback: (
      url: string,
    ) => Effect.Effect<{ ok: boolean; returnTo: string }, CircuithubBrowserError>;
  }
>()("t3/tscircuit/circuithub/CircuithubBrowser") {}

const make = Effect.gen(function* () {
  const sessions = new Map<
    AuthSessionId,
    { service: ReturnType<typeof createCircuithubService>; returnTo: string }
  >();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const entry of sessions.values()) entry.service.close();
      sessions.clear();
    }),
  );
  const request = Effect.fn("CircuithubBrowser.request")(
    (sessionId: AuthSessionId, input: CircuithubBrowserRequest, context?: LoginContext) =>
      Effect.tryPromise({
        try: async () => {
          let entry = sessions.get(sessionId);
          if (!entry) {
            entry = {
              returnTo: "/",
              service: createCircuithubService({
                readSession: async () => null,
                writeSession: async () => false,
                clearSession: async () => {},
                openBrowser: async () => true,
              }),
            };
            sessions.set(sessionId, entry);
          }
          const response = await entry.service.request(
            input.action === "complete_login"
              ? { action: "complete_login", callbackUrl: Redacted.value(input.callbackUrl) }
              : input,
            input.action === "login" ? context?.callbackUri : undefined,
          );
          if (input.action === "login" && context && response.account.loginPending)
            entry.returnTo = context.returnTo;
          const authorizationUrl = entry.service.authorizationUrl;
          if (input.action === "logout" && response.ok) {
            entry.service.close();
            sessions.delete(sessionId);
          }
          return { ...response, authorizationUrl };
        },
        catch: (cause) => new CircuithubBrowserError({ cause }),
      }),
  );
  // The callback is public; its one-use state locates the initiating account and PKCE verifies the code.
  const callback = Effect.fn("CircuithubBrowser.callback")((value: string) =>
    Effect.tryPromise({
      try: async () => {
        let state: string | null;
        try {
          state = new URL(value).searchParams.get("state");
        } catch {
          return { ok: false, returnTo: "/" };
        }
        if (!state) return { ok: false, returnTo: "/" };
        for (const entry of sessions.values()) {
          const authorizationUrl = entry.service.authorizationUrl;
          if (!authorizationUrl || new URL(authorizationUrl).searchParams.get("state") !== state)
            continue;
          const response = await entry.service.request({
            action: "complete_login",
            callbackUrl: value,
          });
          return { ok: response.ok && response.account.connected, returnTo: entry.returnTo };
        }
        return { ok: false, returnTo: "/" };
      },
      catch: () =>
        new CircuithubBrowserError({ cause: new Error("Could not complete CircuitHub sign-in.") }),
    }),
  );
  return CircuithubBrowser.of({ request, callback });
});
export const layer = Layer.effect(CircuithubBrowser, make);
