import * as SecureRandom from "effect/crypto/SecureRandom";
import { authorizationCompleteHtml } from "./authorizationComplete.ts";
import {
  AuthProvidersManageScope,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { HttpServerRequest } from "effect/http";
import { failEnvironmentInternal, requireEnvironmentScope } from "../../auth/http.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as CircuithubBrowser from "./CircuithubBrowser.ts";

const callbackHeaders = {
  "cache-control": "no-store",
  pragma: "no-cache",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'",
};
function externalRequestUrl(request: HttpServerRequest.HttpServerRequest) {
  const url = Option.getOrNull(requestUrl(request));
  const host = request.headers["x-forwarded-host"];
  if (url && host) {
    try {
      const origin = new URL(`${url.protocol}//${host}`);
      if (
        origin.host !== host ||
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash
      )
        return null;
      url.host = origin.host;
    } catch {
      return null;
    }
  }
  return url;
}

function returnToApp(origin: string, referrer: string | undefined) {
  try {
    const url = new URL(referrer ?? "");
    if (url.origin === origin && url.pathname !== "/api/circuithub/callback")
      return `${origin}${url.pathname}`;
  } catch {
    /* A missing referrer returns to the app home. */
  }
  return `${origin}/`;
}

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "circuithub",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* CircuithubBrowser.CircuithubBrowser;
    return handlers
      .handle(
        "request",
        Effect.fn("circuithub.http.request")(function* (args) {
          yield* requireEnvironmentScope(AuthProvidersManageScope);
          const principal = yield* EnvironmentAuthenticatedPrincipal;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = externalRequestUrl(request);
          if (args.payload.action === "login" && !url)
            return yield* failEnvironmentInternal(
              "internal_error",
              new Error("Could not determine the public CircuitHub callback URL."),
            );
          let context: { callbackUri: string; returnTo: string } | undefined;
          if (args.payload.action === "login" && url) {
            const returnTo = returnToApp(url.origin, request.headers.referer);
            context = { callbackUri: `${url.origin}/api/circuithub/callback`, returnTo };
          }
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            Effect.succeed(
              HttpServerResponse.setHeaders(response, {
                "cache-control": "no-store",
                pragma: "no-cache",
              }),
            ),
          );
          return yield* service
            .request(principal.sessionId, args.payload, context)
            .pipe(Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)));
        }),
      )
      .handleRaw("callback", ({ request }) =>
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({
            "url.full": "/api/circuithub/callback",
            "url.query": "[REDACTED]",
          });
          const url = externalRequestUrl(request);
          if (url) {
            const result = yield* service
              .callback(url.href)
              .pipe(Effect.orElseSucceed(() => ({ ok: false, returnTo: "/" })));
            if (result.ok) {
              const nonce = SecureRandom.uuidV4Unsafe();
              return HttpServerResponse.text(authorizationCompleteHtml(nonce), {
                contentType: "text/html",
                headers: {
                  ...callbackHeaders,
                  "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
                },
              });
            }
          }
          return HttpServerResponse.text(
            "CircuitHub sign-in could not complete. Return to the app and start sign-in again.",
            { status: 400, headers: callbackHeaders },
          );
        }),
      );
  }),
);
