import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Etag from "effect/http/Etag";
import { expect, it, vi } from "vite-plus/test";
import {
  AuthSessionId,
  CircuithubBrowserResponse,
  AuthProvidersManageScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentAuthInvalidError,
  EnvironmentCircuithubHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http";
import * as CircuithubBrowser from "../../../src/tscircuit/circuithub/CircuithubBrowser.ts";
import { layer } from "../../../src/tscircuit/circuithub/http.ts";

const id = Schema.decodeSync(AuthSessionId)("browser-test");
const decodeResponse = Schema.decodeUnknownSync(CircuithubBrowserResponse);
it.each(["unauthenticated", "read-only", "provider-manager"] as const)(
  "authorizes CircuitHub requests for %s",
  async (role) => {
    const request = vi.fn(() =>
      Effect.succeed({
        ok: true,
        account: {
          connected: false,
          displayName: null,
          expiresAt: null,
          loginPending: false,
          persistent: false,
          progress: null,
        },
        quote: null,
        error: null,
        authorizationUrl: null,
      }),
    );
    const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
      role === "unauthenticated"
        ? Effect.fail(
            new EnvironmentAuthInvalidError({
              code: "auth_invalid",
              reason: "missing_credential",
              traceId: "test",
            }),
          )
        : effect.pipe(
            Effect.provideService(EnvironmentAuthenticatedPrincipal, {
              sessionId: id,
              subject: "test",
              method: "browser-session-cookie",
              scopes: new Set(role === "provider-manager" ? [AuthProvidersManageScope] : []),
            }),
          ),
    );
    const routes = HttpApiBuilder.layer(
      HttpApi.make("environment").add(EnvironmentCircuithubHttpApi),
    ).pipe(
      Layer.provide(layer),
      Layer.provide(auth),
      Layer.provide(
        Layer.succeed(CircuithubBrowser.CircuithubBrowser, {
          request,
          callback: () => Effect.succeed({ ok: false, returnTo: "/" }),
        }),
      ),
      Layer.provide(NodeHttpPlatform.layer),
      Layer.provide(NodeServices.layer),
      Layer.provide(Etag.layerWeak),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    try {
      const response = await handler(
        new Request("https://preview.example/api/circuithub", {
          method: "POST",
          headers: { "content-type": "application/json", host: "preview.example" },
          body: JSON.stringify({ action: "login" }),
        }),
      );
      expect(response.status).toBe(
        role === "provider-manager" ? 200 : role === "unauthenticated" ? 401 : 403,
      );
      if (role === "provider-manager") {
        expect(request).toHaveBeenCalledWith(
          id,
          { action: "login" },
          {
            callbackUri: "https://preview.example/api/circuithub/callback",
            returnTo: "https://preview.example/",
          },
        );
        expect(response.headers.get("cache-control")).toBe("no-store");
      } else expect(request).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  },
);

it("completes an HTTPS OAuth callback without app credentials and shows a closeable confirmation without reopening the app", async () => {
  const issuer = "https://app.circuithub.com";
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("oauth-authorization-server"))
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        registration_endpoint: `${issuer}/oauth/register`,
        token_endpoint: `${issuer}/oauth/token`,
        revocation_endpoint: `${issuer}/oauth/revoke`,
      });
    if (String(url).endsWith("/register")) return Response.json({ client_id: "web-client" });
    if (String(url).endsWith("/token"))
      return Response.json({
        access_token: "cha_web_secret",
        refresh_token: "chr_web_secret",
        expires_in: 3600,
        scope: "read design issues",
      });
    throw new Error("Unexpected OAuth call");
  });
  const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.authorization !== "Bearer manager")
        return yield* new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "test",
        });
      return yield* effect.pipe(
        Effect.provideService(EnvironmentAuthenticatedPrincipal, {
          sessionId: id,
          subject: "test",
          method: "browser-session-cookie",
          scopes: new Set([AuthProvidersManageScope]),
        }),
      );
    }),
  );
  const routes = HttpApiBuilder.layer(
    HttpApi.make("environment").add(EnvironmentCircuithubHttpApi),
  ).pipe(
    Layer.provide(layer),
    Layer.provide(auth),
    Layer.provide(CircuithubBrowser.layer),
    Layer.provide(NodeHttpPlatform.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(Etag.layerWeak),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  const headers = {
    host: "internal.example",
    "x-forwarded-host": "preview.example",
    "x-forwarded-proto": "https",
  };
  try {
    const login = await handler(
      new Request("http://internal.example/api/circuithub", {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          authorization: "Bearer manager",
          referer: "https://preview.example/project/thread",
        },
        body: JSON.stringify({ action: "login" }),
      }),
    );
    const pending = decodeResponse(await login.json());
    expect(login.status).toBe(200);
    const authorize = new URL(pending.authorizationUrl!);
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      "https://preview.example/api/circuithub/callback",
    );
    const callback = new URL(authorize.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", authorize.searchParams.get("state")!);
    callback.searchParams.set("code", "web-code");
    callback.searchParams.set("iss", issuer);
    const wrong = new URL(callback);
    wrong.searchParams.set("state", "unknown-state");
    expect((await handler(new Request(wrong, { headers }))).status).toBe(400);
    const foreign = new URL(callback);
    foreign.searchParams.set("iss", "https://evil.example");
    expect((await handler(new Request(foreign, { headers }))).status).toBe(400);
    const connected = await handler(new Request(callback, { headers }));
    expect(connected.status).toBe(200);
    expect(connected.headers.get("location")).toBeNull();
    const confirmation = await connected.text();
    expect(confirmation).toContain("CircuitHub connected");
    expect(confirmation).toContain("You can close this tab");
    expect(confirmation).toContain("window.close()");
    expect(confirmation).not.toContain("cha_web_secret");
    expect(confirmation).not.toContain("chr_web_secret");
    expect(confirmation).not.toContain("web-code");
    expect(confirmation).not.toContain("preview.example/project/thread");
    expect(connected.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(connected.headers.get("cache-control")).toBe("no-store");
    expect(connected.headers.get("referrer-policy")).toBe("no-referrer");
    const status = await handler(
      new Request("http://internal.example/api/circuithub", {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          authorization: "Bearer manager",
        },
        body: JSON.stringify({ action: "status" }),
      }),
    );
    const response = decodeResponse(await status.json());
    expect(response.account.connected).toBe(true);
    expect(JSON.stringify(response)).not.toContain("cha_web_secret");
    expect(JSON.stringify(response)).not.toContain("chr_web_secret");
    expect((await handler(new Request(callback, { headers }))).status).toBe(400);
  } finally {
    await dispose();
  }
});
