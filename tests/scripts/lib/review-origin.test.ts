import assert from "node:assert/strict"
import test from "node:test"
import { canonicalPreviewRedirect, reviewNavigationUrl, restoreReviewForwardedOrigin } from "../../../scripts/lib/review-origin.ts"

const branch = "https://tscircuit-desktop-git-feat-circuithub-desktop-quotes-tscircuit.vercel.app"
const deployment = "https://tscircuit-desktop-abcdefgh-tscircuit.vercel.app"
test("a long branch alias uses the short trusted deployment origin and preserves the app path", () => {
  assert.equal(canonicalPreviewRedirect(branch, "/project/thread?tab=order", [branch, deployment]), `${deployment}/project/thread?tab=order`)
  assert.equal(canonicalPreviewRedirect(deployment, "/", [branch, deployment]), null)
})
test("preview redirects never leave the configured origin", () => {
  for (const path of ["https://evil.example/", "//evil.example/", "/\\evil.example/"]) {
    assert.equal(reviewNavigationUrl(deployment, path), `${deployment}/`)
  }
  assert.equal(new URL(reviewNavigationUrl(deployment, `${deployment}//safe-path`)).origin, deployment)
})

test("the authenticated sandbox gateway restores the public callback origin after ingress rewrites", () => {
  const headers = { "x-forwarded-host": "sb-private.vercel.run", "x-forwarded-proto": "http" }
  restoreReviewForwardedOrigin(headers, deployment)
  const callback = new URL("/api/circuithub/callback", `${headers["x-forwarded-proto"]}://${headers["x-forwarded-host"]}`)
  assert.equal(callback.href, `${deployment}/api/circuithub/callback`)
})
