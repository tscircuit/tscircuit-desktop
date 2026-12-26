import assert from "node:assert/strict"
import { test } from "node:test"
import {
  composePatch,
  hasPlaceholderNote,
  patchFileName,
  readNote,
  upstreamPathOf,
} from "../../../scripts/lib/patch-files.ts"

const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b"

test("a patch is named after the upstream file it changes", () => {
  const path = "packages/contracts/src/settings.ts"
  assert.equal(patchFileName(path), "packages__contracts__src__settings.ts.patch")
  assert.equal(upstreamPathOf(patchFileName(path)), path)
})

test("patch names distinguish literal underscores from directory separators", () => {
  const paths = [
    "views/panel.ts",
    "views__panel.ts",
    "views/_panel.ts",
    "views_/panel.ts",
    "views/__tests__/a__b.ts",
    "views/%5F%25_panel.ts",
  ]
  assert.equal(patchFileName("views/_panel.ts"), "views___panel.ts.patch")
  assert.equal(new Set(paths.map(patchFileName)).size, paths.length)
  for (const path of paths) assert.equal(upstreamPathOf(patchFileName(path)), path)
})

test("the note above the diff is kept apart from the diff", () => {
  const patch = composePatch("Why this exists.\nSecond line.", DIFF)
  assert.equal(readNote(patch), "Why this exists.\nSecond line.")
  assert.ok(patch.endsWith("+b\n"))
  assert.equal(hasPlaceholderNote(patch), false)
})

test("a new patch gets a placeholder note that asks to be replaced", () => {
  assert.equal(hasPlaceholderNote(composePatch("", DIFF)), true)
})

test("a hunk that ends with a blank context line keeps that line", () => {
  const diff = ["diff --git a/a.txt b/a.txt", "@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " "].join("\n")
  assert.ok(composePatch("Why.", `${diff}\n`).endsWith("+TWO\n \n"))
})
