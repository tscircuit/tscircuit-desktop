import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { canonicalPreviewRedirect, reviewNavigationUrl } from "../../../scripts/lib/review-origin.ts"
import { manifestProblems, readManifest, sha512Of } from "../../../scripts/lib/update-manifest.ts"

test("manifestProblems rejects traversal/directory entries and readManifest rejects blank sizes", () => {
  const root = mkdtempSync(join(tmpdir(), "manifest-guards-"))
  try {
    const releaseDir = join(root, "release")
    mkdirSync(releaseDir)
    const outsideFile = join(root, "secret.bin")
    writeFileSync(outsideFile, "outside")
    const subdir = join(releaseDir, "subdir")
    mkdirSync(subdir)

    const traversalManifest = join(releaseDir, "latest-traversal.yml")
    writeFileSync(
      traversalManifest,
      [
        "version: 0.1.20",
        "files:",
        "  - url: ../secret.bin",
        `    sha512: ${sha512Of(outsideFile)}`,
        "    size: 7",
        "",
      ].join("\n"),
    )
    const traversalProblems = manifestProblems(traversalManifest, "0.1.20")
    assert.equal(traversalProblems.length, 1)
    assert.match(traversalProblems[0]!, /not being published/)

    const dirManifest = join(releaseDir, "latest-dir.yml")
    writeFileSync(
      dirManifest,
      ["version: 0.1.20", "files:", "  - url: subdir", "    sha512: abc", "    size: 0", ""].join("\n"),
    )
    const dirProblems = manifestProblems(dirManifest, "0.1.20")
    assert.equal(dirProblems.length, 1)
    assert.match(dirProblems[0]!, /not being published/)

    const parsedBlankSize = readManifest(
      ["version: 0.1.20", "files:", "  - url: app.zip", "    sha512: abc", "    size: ''", ""].join("\n"),
    )
    assert.equal(Number.isNaN(parsedBlankSize.files[0]!.size), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("reviewNavigationUrl normalizes origin and canonicalPreviewRedirect skips malformed origins", () => {
  assert.equal(
    reviewNavigationUrl("https://PREVIEW.example.com/", "/thread/123?tab=pcb"),
    "https://preview.example.com/thread/123?tab=pcb",
  )
  assert.equal(
    reviewNavigationUrl("https://preview.example.com:443", "//evil.example/steal"),
    "https://preview.example.com/",
  )

  const longOrigin =
    "https://tscircuit-desktop-git-very-long-feature-branch-name-example.vercel.app"
  assert.equal(
    canonicalPreviewRedirect(longOrigin, "/thread/42", [
      "not-a-valid-url",
      "https://short-preview.vercel.app/",
    ]),
    "https://short-preview.vercel.app/thread/42",
  )
})

test("readRenames rejects empty from or pattern rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "renames-guards-"))
  try {
    const emptyFrom = join(dir, "empty-from.json")
    writeFileSync(
      emptyFrom,
      JSON.stringify({
        paths: ["apps"],
        rules: [{ from: "", to: "tscircuit", why: "empty from should fail" }],
      }),
    )
    const res1 = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { readRenames } from "./scripts/lib/renames.ts"; readRenames(${JSON.stringify(emptyFrom)})`,
      ],
      { encoding: "utf8" },
    )
    assert.notEqual(res1.status, 0)
    assert.match(res1.stderr, /non-empty/)

    const emptyPattern = join(dir, "empty-pattern.json")
    writeFileSync(
      emptyPattern,
      JSON.stringify({
        paths: ["apps"],
        rules: [{ pattern: "", to: "tscircuit", why: "empty pattern should fail" }],
      }),
    )
    const res2 = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { readRenames } from "./scripts/lib/renames.ts"; readRenames(${JSON.stringify(emptyPattern)})`,
      ],
      { encoding: "utf8" },
    )
    assert.notEqual(res2.status, 0)
    assert.match(res2.stderr, /non-empty/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
