/** A complete same-origin URL also keeps paths beginning with // from becoming redirects to another host. */
export function reviewNavigationUrl(origin: string, path: string) {
  let baseOrigin = origin
  try {
    baseOrigin = new URL(origin).origin
    const target = new URL(path, baseOrigin)
    if (target.origin === baseOrigin) {
      target.hash = ""
      return target.href
    }
  } catch {}
  return `${baseOrigin.replace(/\/+$/, "")}/`
}

/** CircuitHub limits an OAuth redirect's host and port to 60 characters. */
export function canonicalPreviewRedirect(origin: string, path: string, allowedOrigins: readonly string[]) {
  if (new URL(origin).host.length <= 60) return null
  const canonical = allowedOrigins.find((candidate) => {
    try {
      const url = new URL(candidate)
      return url.protocol === "https:" && url.host.length <= 60
    } catch {
      return false
    }
  })
  return canonical ? reviewNavigationUrl(canonical, path) : null
}

/** Restore the trusted app origin after the sandbox ingress replaces forwarded headers. */
export function restoreReviewForwardedOrigin(headers: Record<string, string | string[] | undefined>, origin: string) {
  const url = new URL(origin)
  headers["x-forwarded-host"] = url.host
  headers["x-forwarded-proto"] = url.protocol.slice(0, -1)
}
