import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")
const selection = workflow.match(/^          release="\$GITHUB_WORKSPACE\/\.t3code\/release"\n[\s\S]*?(?=^          deb=)/m)?.[0]
assert.ok(selection, "Linux package checks must select an AppImage before inspecting the .deb")

const version = "0.1.81"
const stable = "tscircuit-desktop-x86_64.AppImage"
const preview = `tscircuit-desktop-${version}-x86_64.AppImage`
for (const fixture of [
  { name: "release with an update feed", feed: true, image: stable, valid: true },
  { name: "preview without an update feed", feed: false, image: preview, valid: true },
  { name: "release containing only the obsolete versioned name", feed: true, image: preview, valid: false },
  { name: "preview containing only the release name", feed: false, image: stable, valid: false },
  { name: "missing AppImage", feed: true, image: null, valid: false },
]) {
  test(`Linux workflow selects the built AppImage: ${fixture.name}`, () => {
    const root = mkdtempSync(join(tmpdir(), "tscircuit linux release "))
    try {
      const release = join(root, ".t3code", "release")
      mkdirSync(release, { recursive: true })
      if (fixture.feed) writeFileSync(join(release, "latest-linux.yml"), `version: ${version}\n`)
      if (fixture.image) writeFileSync(join(release, fixture.image), "fixture")
      const result = spawnSync("bash", ["-euo", "pipefail", "-c", `${selection}\ntest -f "$appimage"\nprintf '%s\\n' "$appimage"`], {
        env: { ...process.env, GITHUB_WORKSPACE: root.replaceAll("\\", "/"), VERSION: version },
        encoding: "utf8",
      })
      assert.ifError(result.error)
      assert.equal(result.status, fixture.valid ? 0 : 1, result.stderr)
      if (fixture.valid) assert.equal(result.stdout.trim().split("\n").at(-1), join(release, fixture.image!).replaceAll("\\", "/"))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
