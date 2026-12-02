import assert from "node:assert/strict"
import test from "node:test"
import { handOffPrivateDrive, isPrivateBuildApproved, privateBuildCookie, privateReviewGate, privateReviewIdentity } from "../../../scripts/lib/private-review.ts"

const settings = { origin: "https://private.example.com", configuredOrigin: "https://private.example.com", reviewer: "a".repeat(64), revision: "111111111111" }

test("only the configured private origin reuses a profile, never ordinary PR previews", () => {
  const first = privateReviewIdentity(settings)!
  const next = privateReviewIdentity({ ...settings, revision: "222222222222" })!
  assert.equal(first.driveName, next.driveName)
  assert.notEqual(first.sandboxName, next.sandboxName)
  assert.notEqual(first.approval, next.approval)
  assert.notEqual(first.driveName, privateReviewIdentity({ ...settings, reviewer: "b".repeat(64) })!.driveName)
  assert.equal(privateReviewIdentity({ ...settings, origin: "https://pr.example.com" }), null)
  assert.equal(privateReviewIdentity({ ...settings, configuredOrigin: undefined }), null)
  assert.throws(() => privateReviewIdentity({ ...settings, configuredOrigin: "http://private.example.com" }))
})

test("approval is bound to the build, private origin and browser profile", () => {
  const identity = privateReviewIdentity(settings)!
  const cookie = `${privateBuildCookie}=${identity.approval}`
  assert.equal(isPrivateBuildApproved({ cookie, approval: identity.approval }), true)
  assert.equal(isPrivateBuildApproved({ cookie: undefined, approval: identity.approval }), false)
  assert.equal(isPrivateBuildApproved({ cookie: `${privateBuildCookie}=x`, approval: identity.approval }), false)
  for (const changed of [{ revision: "222222222222" }, { reviewer: "b".repeat(64) }]) {
    assert.equal(isPrivateBuildApproved({ cookie, approval: privateReviewIdentity({ ...settings, ...changed })!.approval }), false)
  }
})

test("handoff requires consent and stops only the same owner's older runtime before mounting", async () => {
  const { owner, sandboxName } = privateReviewIdentity(settings)!
  const stopped: string[] = []
  const stop = async (name: string) => { stopped.push(name) }
  const old = `private-${owner}-000000000000`
  await assert.rejects(handOffPrivateDrive({ currentSandboxName: old, sandboxName, owner, approved: false, stop }))
  await assert.rejects(handOffPrivateDrive({ currentSandboxName: "private-someone-else", sandboxName, owner, approved: true, stop }))
  assert.deepEqual(stopped, [])
  await handOffPrivateDrive({ currentSandboxName: old, sandboxName, owner, approved: true, stop })
  assert.deepEqual(stopped, [old])
  await handOffPrivateDrive({ currentSandboxName: sandboxName, sandboxName, owner, approved: true, stop })
  await handOffPrivateDrive({ currentSandboxName: undefined, sandboxName, owner, approved: true, stop })
  assert.deepEqual(stopped, [old])
})

test("a failed handoff never admits a second writer", async () => {
  const { owner, sandboxName } = privateReviewIdentity(settings)!
  await assert.rejects(handOffPrivateDrive({ currentSandboxName: `private-${owner}-old`, sandboxName, owner, approved: true, stop: async () => { throw new Error("still running") } }), /still running/)
})


test("only a same-origin POST approves a build; API and socket traffic cannot bypass consent", () => {
  const approval = privateReviewIdentity(settings)!.approval
  const request = { origin: settings.origin, requestOrigin: undefined, method: "GET", path: "/", cookie: undefined, approval, navigation: true }
  const page = privateReviewGate(request)!
  assert.equal(page.status, 200)
  assert.equal(page.headers["Set-Cookie"], undefined)
  assert.equal(page.headers["Cache-Control"], "no-store")
  assert.match(page.body, /stops the previous workspace/)
  for (const requestOrigin of [undefined, "https://evil.example"]) {
    assert.equal(privateReviewGate({ ...request, method: "POST", path: "/_review/private/approve", requestOrigin, navigation: false })!.status, 403)
  }
  const accepted = privateReviewGate({ ...request, method: "POST", path: "/_review/private/approve", requestOrigin: settings.origin, navigation: false })!
  assert.equal(accepted.status, 303)
  assert.match(accepted.headers["Set-Cookie"]!, /HttpOnly; Secure; SameSite=Lax/)
  assert.equal(privateReviewGate({ ...request, navigation: false })!.status, 403)
  assert.equal(privateReviewGate({ ...request, cookie: `${privateBuildCookie}=${approval}`, navigation: false }), null)
})
