import assert from "node:assert/strict";
import test from "node:test";
import { routeViewerRequest } from "../overlay/apps/desktop/src/tscircuit/circuitViewerHost.ts";

test("routeViewerRequest normalizes viewer hostname case and rejects port or userinfo authorities", () => {
  assert.deepEqual(
    routeViewerRequest({
      requestUrl: "tscircuit-desktop://VIEWER/frame.html",
      method: "get",
      appHost: "app",
    }),
    {
      kind: "viewer",
      appUrl: "tscircuit-desktop://app/tscircuit-viewer/frame.html",
    },
  );

  for (const url of [
    "tscircuit-desktop://VIEWER/index.html",
    "tscircuit-desktop://viewer:80/index.html",
    "tscircuit-desktop://viewer:80/frame.html",
    "tscircuit-desktop://user@viewer/frame.html",
  ]) {
    assert.deepEqual(
      routeViewerRequest({ requestUrl: url, method: "GET", appHost: "app" }),
      { kind: "not_found" },
    );
  }
});
