import { createHash, createHmac, timingSafeEqual } from "node:crypto"

// The seeded database stores this absolute workspace path. Mount persisted data at the same path.
export const privateReviewHome = "/tmp/tscircuit-hosted-review"
export const privateBuildCookie = "__Host-tscircuit-private-build"

export function privateReviewIdentity({ origin, configuredOrigin, reviewer, revision }: {
  origin: string
  configuredOrigin?: string
  reviewer: string
  revision: string
}) {
  if (!configuredOrigin) return null
  const configured = new URL(configuredOrigin)
  if (configured.protocol !== "https:" || configured.origin !== configuredOrigin || configured.host.length > 60) {
    throw new Error("REVIEW_PRIVATE_ORIGIN must be an HTTPS origin with a host of at most 60 characters.")
  }
  if (origin !== configuredOrigin) return null
  const owner = createHash("sha256").update(origin).update("\0").update(reviewer).digest("hex").slice(0, 32)
  return {
    owner,
    driveName: `review-home-${owner}`,
    sandboxName: `private-${owner}-${revision}`,
    approval: createHmac("sha256", reviewer).update(origin).update("\0").update(revision).digest("hex"),
  }
}

export function isPrivateBuildApproved({ cookie, approval }: { cookie: string | undefined; approval: string }) {
  const value = cookie?.split(/;\s*/).find((part) => part.startsWith(`${privateBuildCookie}=`))?.slice(privateBuildCookie.length + 1)
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value, "hex"), Buffer.from(approval, "hex"))
}

export async function handOffPrivateDrive({ currentSandboxName, sandboxName, owner, approved, stop }: {
  currentSandboxName: string | undefined
  sandboxName: string
  owner: string
  approved: boolean
  stop: (name: string) => Promise<void>
}) {
  if (!approved) throw new Error("Approve this build before using saved connections.")
  if (!currentSandboxName || currentSandboxName === sandboxName) return
  if (!currentSandboxName.startsWith(`private-${owner}-`)) throw new Error("The private workspace is owned by another profile.")
  await stop(currentSandboxName)
}

export const privateReviewApprovalPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Private test workspace</title><style>body{font:16px system-ui;background:#101114;color:#eee;max-width:580px;margin:12vh auto;padding:24px;line-height:1.6}button{padding:12px 18px;font:inherit;border:0;border-radius:8px;background:#4368ec;color:white;cursor:pointer}small{color:#aaa}</style><h1>Use your saved connections?</h1><p>This private workspace keeps provider sign-ins and project data when you update the app.</p><p>Continue only if you trust this build. It will be able to use your saved connections. Moving to this build stops the previous workspace, including any running agents.</p><form method="post" action="/_review/private/approve"><button>Use this build with my saved connections</button></form><p><small>Regular PR previews have separate workspaces. Clearing this browser's cookies creates a new private profile.</small></p></html>`


export function privateReviewGate(options: {
  origin: string
  requestOrigin: string | undefined
  method: string | undefined
  path: string | undefined
  cookie: string | undefined
  approval: string
  navigation: boolean
}): { status: number; headers: Record<string, string>; body: string } | null {
  if (isPrivateBuildApproved(options)) return null
  const headers: Record<string, string> = { "Cache-Control": "no-store" }
  if (options.method === "POST" && options.path === "/_review/private/approve" && options.requestOrigin === options.origin) {
    return { status: 303, headers: { ...headers, Location: `${options.origin}/`, "Set-Cookie": `${privateBuildCookie}=${options.approval}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` }, body: "" }
  }
  return options.navigation
    ? { status: 200, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" }, body: privateReviewApprovalPage }
    : { status: 403, headers, body: "Approve this build from the private workspace page." }
}
