import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { run } from "./lib/exec.ts"
import { checkoutDir, repoRoot } from "./lib/paths.ts"

const base = process.argv[2]
if (!base || !/^[a-f0-9]{40}$/i.test(base)) {
  throw new Error("Pass the pull request's base commit SHA.")
}
const hookPath = "apps/web/src/tscircuit/useNativeDesignPreview.ts"
const testPath = "apps/web/tests/tscircuit/nativeDesignNavigation.browser.test.tsx"
const hook = join(checkoutDir, hookPath)
const test = join(checkoutDir, testPath)
const fixedHook = readFileSync(hook, "utf8")
const regression = readFileSync(test, "utf8")
const repro = regression.replace(
  /it\((\s*"resolves case-mismatched Altium project references before opening documents")/,
  "it.fails($1",
)
if (repro === regression) throw new Error("Could not find the Altium casing regression test.")

run("git", ["fetch", "--quiet", "--depth", "1", "origin", base], { cwd: repoRoot })
const originalHook = run("git", ["show", `${base}:overlay/${hookPath}`], { cwd: repoRoot })
const screenshots = join(checkoutDir, "apps/web/tests/tscircuit/__screenshots__/altium-reference-case")
const result = join(screenshots, "result.png")
const capture = (name: string) => {
  rmSync(result, { force: true })
  run(process.execPath, [
    "scripts/run.ts", "--dir", "apps/web", "vp", "test", "run", "--project", "browser",
    "tests/tscircuit/nativeDesignNavigation.browser.test.tsx", "-t", "resolves case-mismatched",
  ], { cwd: repoRoot, inherit: true })
  if (!existsSync(result)) throw new Error(`The ${name} test did not capture its UI.`)
  copyFileSync(result, join(screenshots, `${name}.png`))
}

try {
  writeFileSync(hook, originalHook)
  writeFileSync(test, repro)
  capture("before")
  writeFileSync(hook, fixedHook)
  writeFileSync(test, regression)
  capture("after")
} finally {
  writeFileSync(hook, fixedHook)
  writeFileSync(test, regression)
}
