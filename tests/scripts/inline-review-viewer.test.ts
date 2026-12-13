import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { gunzipSync } from "node:zlib"

test("the protected preview includes every local viewer script in the authenticated frame", () => {
  const repo = mkdtempSync(join(tmpdir(), "desktop-inline-viewer-"))
  try {
    cpSync(new URL("../../scripts/", import.meta.url), join(repo, "scripts"), { recursive: true })
    const viewer = join(repo, ".t3code/apps/web/dist/tscircuit-viewer")
    mkdirSync(viewer, { recursive: true })
    const frame = readFileSync(new URL("../../overlay/apps/web/public/tscircuit-viewer/frame.html", import.meta.url), "utf8")
    writeFileSync(join(viewer, "frame.html"), frame)
    writeFileSync(join(viewer, "viewer-assets.js"), "self.TSCIRCUIT_VIEWER_ASSETS = {};")
    writeFileSync(join(viewer, "runframe.min.js"), 'self.runframeTest = "</script>";')
    const estimator = readFileSync(new URL("../../overlay/apps/web/public/tscircuit-viewer/circuithub-estimate.js", import.meta.url), "utf8")
    writeFileSync(join(viewer, "circuithub-estimate.js"), estimator)
    const result = spawnSync(process.execPath, [join(repo, "scripts/inline-review-viewer.ts")], { encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    const inlined = readFileSync(join(viewer, "frame.html"), "utf8")
    assert.deepEqual([...inlined.matchAll(/<script\s+src="\.\/([^\"]+)"/g)].map((match) => match[1]), [])
    assert.ok(inlined.includes("globalThis.TSCIRCUIT_CIRCUITHUB_ESTIMATE ="))
    assert.ok(inlined.includes('self.runframeTest = "<\\/script>";'))
    assert.ok(inlined.includes('localStorage.setItem("pcb_viewer_rendering_engine"'))
    assert.equal(gunzipSync(readFileSync(join(viewer, "frame.html.gz"))).toString(), inlined)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})
