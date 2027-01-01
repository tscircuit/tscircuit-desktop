/**
 * Exercises setup, export and bump end to end against a tiny stand-in for
 * upstream, so the workflow is tested without downloading T3 Code.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { NOTE_PLACEHOLDER, patchFileName, readNote } from "../../scripts/lib/patch-files.ts"

const UPSTREAM_FILE = `${["one", "two", "three", "four", "five", "six", "seven", "eight"].join("\n")}\n`

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    { cwd, encoding: "utf8" },
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

/** A fake upstream with one commit, and a copy of these scripts pinned to it. */
function createSandbox(extraUpstreamFiles: Record<string, string | Buffer> = {}) {
  const root = mkdtempSync(join(tmpdir(), "tscircuit-desktop-test-"))
  const upstream = join(root, "upstream")
  const repo = join(root, "repo")
  const checkout = join(repo, ".t3code")

  mkdirSync(upstream)
  git(upstream, "init", "--quiet", "--initial-branch=main")
  // Lets a local path serve a single commit by hash, as GitHub does.
  git(upstream, "config", "uploadpack.allowAnySHA1InWant", "true")
  writeFileSync(join(upstream, "app.txt"), UPSTREAM_FILE)
  for (const [path, content] of Object.entries(extraUpstreamFiles)) {
    mkdirSync(dirname(join(upstream, path)), { recursive: true })
    writeFileSync(join(upstream, path), content)
  }
  const commitUpstream = (message: string) => {
    git(upstream, "add", "--all")
    git(upstream, "commit", "--quiet", "-m", message)
    return git(upstream, "rev-parse", "HEAD")
  }
  const firstCommit = commitUpstream("first")

  mkdirSync(repo)
  cpSync(new URL("../../scripts/", import.meta.url), join(repo, "scripts"), { recursive: true })
  writeFileSync(
    join(repo, "upstream.json"),
    JSON.stringify({ repository: upstream, branch: "main", commit: firstCommit }),
  )

  const script = (name: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(repo, "scripts", `${name}.ts`), ...args], {
      encoding: "utf8",
    })
  const editUpstream = (from: string, to: string) => {
    const path = join(upstream, "app.txt")
    writeFileSync(path, readFileSync(path, "utf8").replace(from, to))
    return commitUpstream(`${from} to ${to}`)
  }
  const pinnedCommit = () =>
    (JSON.parse(readFileSync(join(repo, "upstream.json"), "utf8")) as { commit: string }).commit

  const writeRenames = (rules: Array<Record<string, string>>) =>
    writeFileSync(join(repo, "renames.json"), JSON.stringify({ paths: ["."], rules }))

  return { repo, checkout, script, editUpstream, pinnedCommit, writeRenames }
}

/** Makes the two kinds of change a contributor can make, then saves them. */
function makeAndExportChanges(sandbox: ReturnType<typeof createSandbox>) {
  const { repo, checkout, script } = sandbox
  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, "added.txt"), "only in tscircuit desktop\n")
  writeFileSync(join(checkout, "app.txt"), UPSTREAM_FILE.replace("two", "TWO"))
  assert.equal(script("export").status, 0)

  const patch = join(repo, "patches", "app.txt.patch")
  writeFileSync(patch, readFileSync(patch, "utf8").replace(NOTE_PLACEHOLDER, "Shout line two."))
  return patch
}

test("export puts new files in overlay/ and edits to upstream files in patches/", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script } = sandbox

  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, "added.txt"), "only in tscircuit desktop\n")
  writeFileSync(join(checkout, "app.txt"), UPSTREAM_FILE.replace("two", "TWO"))
  assert.equal(script("export").status, 0)

  assert.equal(
    readFileSync(join(repo, "overlay", "added.txt"), "utf8"),
    "only in tscircuit desktop\n",
  )
  const patch = readFileSync(join(repo, "patches", "app.txt.patch"), "utf8")
  assert.match(patch, /^-two$/m)
  assert.match(patch, /^\+TWO$/m)
  assert.equal(existsSync(join(repo, "overlay", "app.txt")), false)
})

test("export and setup preserve files that used to share one patch name", () => {
  const nested = "views/panel.ts"
  const flat = "views__panel.ts"
  const { repo, checkout, script } = createSandbox({
    [nested]: "first\n",
    [flat]: "second\n",
  })
  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, nested), "first edit\n")
  writeFileSync(join(checkout, flat), "second edit\n")

  assert.equal(script("export").status, 0)
  for (const name of readdirSync(join(repo, "patches"))) {
    const patch = join(repo, "patches", name)
    writeFileSync(patch, readFileSync(patch, "utf8").replace(NOTE_PLACEHOLDER, name))
  }
  assert.equal(script("export", "--check").status, 0)
  assert.equal(script("setup", "--no-install").status, 0)
  assert.equal(readFileSync(join(checkout, nested), "utf8"), "first edit\n")
  assert.equal(readFileSync(join(checkout, flat), "utf8"), "second edit\n")
})

test("an old patch note follows its original file when its name becomes ambiguous", () => {
  const { repo, checkout, script } = createSandbox({
    "views/panel.ts": "nested\n",
    "views__panel.ts": "flat\n",
  })
  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, "views__panel.ts"), "flat edit\n")
  const patches = join(repo, "patches")
  mkdirSync(patches, { recursive: true })
  const oldDiff = git(checkout, "diff", "--full-index", "--", "views__panel.ts")
  writeFileSync(join(patches, "views__panel.ts.patch"), "Keep the flat view.\n\n" + oldDiff + "\n")

  writeFileSync(join(checkout, "views/panel.ts"), "nested edit\n")
  assert.equal(script("export").status, 0)
  const note = (file: string) => readNote(readFileSync(join(patches, patchFileName(file)), "utf8"))
  assert.equal(note("views__panel.ts"), "Keep the flat view.")
  assert.equal(note("views/panel.ts"), NOTE_PLACEHOLDER)
})

test("export --check fails until every patch says why it exists", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script } = sandbox

  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, "app.txt"), UPSTREAM_FILE.replace("two", "TWO"))
  assert.equal(script("export").status, 0)

  const unexplained = script("export", "--check")
  assert.equal(unexplained.status, 1)
  assert.match(unexplained.stderr, /need a note/)

  const patch = join(repo, "patches", "app.txt.patch")
  writeFileSync(patch, readFileSync(patch, "utf8").replace(NOTE_PLACEHOLDER, "Shout line two."))
  assert.equal(script("export", "--check").status, 0)

  // The note survives the diff being rewritten.
  assert.equal(script("export").status, 0)
  assert.match(readFileSync(patch, "utf8"), /^Shout line two\.$/m)
})

test("setup rebuilds the same tree from overlay/ and patches/", () => {
  const sandbox = createSandbox()
  const { checkout, script } = sandbox
  makeAndExportChanges(sandbox)

  assert.equal(script("setup", "--no-install", "--force").status, 0)

  assert.equal(readFileSync(join(checkout, "added.txt"), "utf8"), "only in tscircuit desktop\n")
  assert.equal(readFileSync(join(checkout, "app.txt"), "utf8"), UPSTREAM_FILE.replace("two", "TWO"))
  assert.equal(script("export", "--check").status, 0)
})

test("setup refuses to throw away work that was not exported", () => {
  const sandbox = createSandbox()
  const { checkout, script } = sandbox
  assert.equal(script("setup", "--no-install").status, 0)
  writeFileSync(join(checkout, "app.txt"), "unsaved work\n")

  const refused = script("setup", "--no-install")
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /not saved/)
  assert.equal(readFileSync(join(checkout, "app.txt"), "utf8"), "unsaved work\n")

  assert.equal(script("setup", "--no-install", "--force").status, 0)
  assert.equal(readFileSync(join(checkout, "app.txt"), "utf8"), UPSTREAM_FILE)
})

test("bump carries our patches across upstream changes elsewhere in the file", () => {
  const sandbox = createSandbox()
  const { checkout, script, editUpstream, pinnedCommit } = sandbox
  makeAndExportChanges(sandbox)
  const newCommit = editUpstream("seven", "SEPT")

  const bump = script("bump")

  assert.equal(bump.status, 0, bump.stderr)
  assert.equal(pinnedCommit(), newCommit)
  const merged = readFileSync(join(checkout, "app.txt"), "utf8")
  assert.match(merged, /^TWO$/m)
  assert.match(merged, /^SEPT$/m)
  assert.equal(script("export", "--check").status, 0)
})

test("bump stops for a manual merge when upstream rewrites a line we patch", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script, editUpstream, pinnedCommit } = sandbox
  makeAndExportChanges(sandbox)
  const newCommit = editUpstream("two", "deux")

  const bump = script("bump")

  assert.equal(bump.status, 3)
  assert.match(bump.stderr, /app\.txt/)
  assert.equal(pinnedCommit(), newCommit)
  assert.match(readFileSync(join(checkout, "app.txt"), "utf8"), /^<<<<<<< /m)

  // Resolve the conflict the way a person would, then save it.
  writeFileSync(join(checkout, "app.txt"), UPSTREAM_FILE.replace("two", "DEUX"))
  assert.equal(script("export").status, 0)
  const patch = readFileSync(join(repo, "patches", "app.txt.patch"), "utf8")
  assert.match(patch, /^-deux$/m)
  assert.match(patch, /^\+DEUX$/m)
  assert.match(patch, /^Shout line two\.$/m)

  assert.equal(script("setup", "--no-install", "--force").status, 0)
  assert.equal(script("export", "--check").status, 0)
})

test("bump does nothing when the pin is already the tip of the branch", () => {
  const { script, pinnedCommit } = createSandbox()
  const before = pinnedCommit()

  const bump = script("bump")

  assert.equal(bump.status, 0)
  assert.match(bump.stdout, /Already at/)
  assert.equal(pinnedCommit(), before)
})

test("renames.json rewrites upstream text and file names without becoming a patch", () => {
  const source = 'const folder = "~/.t3/userdata";\nconst documentLink = event.data?.t3;\n'
  const sandbox = createSandbox({ "old-name.txt": "made by old-name\n", "state-paths.ts": source })
  const { repo, checkout, script, writeRenames } = sandbox
  const configured = JSON.parse(readFileSync(new URL("../../renames.json", import.meta.url), "utf8"))
  const dataFolderRule = configured.rules.find((rule: { to: string }) => rule.to === ".tscircuit-desktop")
  assert.ok(dataFolderRule)
  writeRenames([{ from: "old-name", to: "new-name", why: "Our name." }, dataFolderRule])

  assert.equal(script("setup", "--no-install").status, 0)

  assert.equal(readFileSync(join(checkout, "new-name.txt"), "utf8"), "made by new-name\n")
  assert.equal(existsSync(join(checkout, "old-name.txt")), false)
  assert.equal(readFileSync(join(checkout, "state-paths.ts"), "utf8"), source.replace("~/.t3/", "~/.tscircuit-desktop/"))
  assert.equal(script("export").status, 0)
  assert.equal(existsSync(join(repo, "patches", "new-name.txt.patch")), false)
  assert.equal(existsSync(join(repo, "overlay", "new-name.txt")), false)
})

test("a patch to a renamed file holds only our own edit", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script, writeRenames } = sandbox
  writeRenames([{ pattern: "\\bthree\\b", to: "trois", why: "A rule with a boundary check." }])
  assert.equal(script("setup", "--no-install").status, 0)

  const renamed = UPSTREAM_FILE.replace("three", "trois")
  assert.equal(readFileSync(join(checkout, "app.txt"), "utf8"), renamed)
  writeFileSync(join(checkout, "app.txt"), renamed.replace("two", "TWO"))
  assert.equal(script("export").status, 0)

  const patch = readFileSync(join(repo, "patches", "app.txt.patch"), "utf8")
  assert.match(patch, /^\+TWO$/m)
  assert.doesNotMatch(patch, /^[-+]t(hree|rois)$/m)
  assert.equal(script("setup", "--no-install", "--force").status, 0)
  assert.equal(readFileSync(join(checkout, "app.txt"), "utf8"), renamed.replace("two", "TWO"))
})

test("bump applies the renames to text upstream adds later", () => {
  const sandbox = createSandbox()
  const { checkout, script, editUpstream, writeRenames } = sandbox
  writeRenames([{ from: "one", to: "uno", why: "Our name." }])
  assert.equal(script("setup", "--no-install").status, 0)
  const app = join(checkout, "app.txt")
  writeFileSync(app, readFileSync(app, "utf8").replace("two", "TWO"))
  assert.equal(script("export").status, 0)
  editUpstream("eight", "eight\none more")

  const bump = script("bump")

  assert.equal(bump.status, 0, bump.stderr)
  const merged = readFileSync(join(checkout, "app.txt"), "utf8")
  assert.match(merged, /^uno$/m)
  assert.match(merged, /^uno more$/m)
  assert.match(merged, /^TWO$/m)
})

test("setup stops when a rename rule no longer matches anything upstream", () => {
  const { script, writeRenames } = createSandbox()
  writeRenames([{ from: "a name upstream dropped", to: "ours", why: "Our name." }])

  const setup = script("setup", "--no-install")

  assert.equal(setup.status, 1)
  assert.match(setup.stderr, /no longer match[\s\S]*a name upstream dropped/)
})

test("an upstream binary file we replace is saved whole in overlay/", () => {
  const upstreamIcon = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
  const ourIcon = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9, 9])
  const sandbox = createSandbox({ "icon.png": upstreamIcon })
  const { repo, checkout, script } = sandbox
  assert.equal(script("setup", "--no-install").status, 0)

  writeFileSync(join(checkout, "icon.png"), ourIcon)
  assert.equal(script("export").status, 0)

  assert.deepEqual(readFileSync(join(repo, "overlay", "icon.png")), ourIcon)
  assert.equal(existsSync(join(repo, "patches", "icon.png.patch")), false)
  assert.equal(script("setup", "--no-install", "--force").status, 0)
  assert.deepEqual(readFileSync(join(checkout, "icon.png")), ourIcon)
  assert.equal(script("export", "--check").status, 0)
})

test("a patch whose last context line is blank still applies", () => {
  const upstreamText = "a\nb\nc\nd\n\ne\nf\ng\n"
  const sandbox = createSandbox({ "gap.txt": upstreamText })
  const { checkout, script } = sandbox
  assert.equal(script("setup", "--no-install").status, 0)

  // Changing "b" leaves "c", "d" and the blank line as the hunk's trailing context.
  writeFileSync(join(checkout, "gap.txt"), upstreamText.replace("b", "B"))
  assert.equal(script("export").status, 0)

  const rebuilt = script("setup", "--no-install", "--force")
  assert.equal(rebuilt.status, 0, rebuilt.stderr)
  assert.equal(readFileSync(join(checkout, "gap.txt"), "utf8"), upstreamText.replace("b", "B"))
})

test("the skill named in skill.json is bundled on every setup and never exported", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script } = sandbox
  const skillRepo = join(repo, "..", "skill")
  mkdirSync(join(skillRepo, "scripts"), { recursive: true })
  git(skillRepo, "init", "--quiet", "--initial-branch=main")
  writeFileSync(join(skillRepo, "SKILL.md"), "first\n")
  writeFileSync(join(skillRepo, "scripts", "run.sh"), "#!/bin/sh\n", { mode: 0o755 })
  writeFileSync(join(skillRepo, ".gitignore"), "node_modules\n")
  git(skillRepo, "add", "--all")
  git(skillRepo, "commit", "--quiet", "-m", "first")
  writeFileSync(
    join(repo, "skill.json"),
    JSON.stringify({ name: "demo", repository: skillRepo, branch: "main", into: "skill.generated.json" }),
  )
  const bundled = () =>
    JSON.parse(readFileSync(join(checkout, "skill.generated.json"), "utf8")) as {
      name: string
      commit: string
      files: Array<{ path: string; content: string; executable: boolean }>
    }

  assert.equal(script("setup", "--no-install").status, 0)
  assert.equal(bundled().commit, git(skillRepo, "rev-parse", "HEAD"))
  assert.deepEqual(
    bundled().files.map((file) => [file.path, file.executable]),
    [
      ["SKILL.md", false],
      ["scripts/run.sh", true],
    ],
  )

  // Generated, so it is neither saved to overlay/ nor treated as unsaved work.
  assert.equal(script("export").status, 0)
  assert.equal(existsSync(join(repo, "overlay", "skill.generated.json")), false)

  writeFileSync(join(skillRepo, "SKILL.md"), "second\n")
  git(skillRepo, "commit", "--quiet", "--all", "-m", "second")
  const again = script("setup", "--no-install")
  assert.equal(again.status, 0, again.stderr)
  assert.equal(bundled().files[0]?.content, "second\n")
})

/** A folder that answers like the npm registry does for one version of a package. */
function publishToFakeRegistry(registry: string, name: string, version: string, files: Record<string, string | Buffer>) {
  const staging = mkdtempSync(join(tmpdir(), "tscircuit-desktop-pkg-"))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(staging, "package", path, ".."), { recursive: true })
    writeFileSync(join(staging, "package", path), content)
  }
  mkdirSync(join(registry, name), { recursive: true })
  const tarball = join(registry, name, `${version}.tgz`)
  assert.equal(spawnSync("tar", ["-czf", tarball, "-C", staging, "package"]).status, 0)
  const manifest = {
    version,
    dist: {
      tarball: `file://${tarball}`,
      integrity: `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`,
    },
  }
  for (const tag of [version, "latest"]) writeFileSync(join(registry, name, tag), JSON.stringify(manifest))
}

test("the viewer named in viewer.json is bundled from npm packages, and never exported", () => {
  const sandbox = createSandbox()
  const { repo, checkout, script } = sandbox
  const registry = join(repo, "..", "registry")
  const viewerSource = "/* RunFrame and its worker */ const runframe_capabilities = []; let runFrameWorker; self.run = props => props.activeTab;"
  publishToFakeRegistry(registry, "tscircuit", "1.2.3", {
    "package.json": JSON.stringify({ dependencies: { "@tscircuit/eval": "^0.0.7" } }),
    "dist/browser.min.js": viewerSource,
  })
  publishToFakeRegistry(registry, "manifold-3d", "3.5.1", {
    "manifold.js": "export default () => ({})",
    "manifold.wasm": Buffer.from([0, 97, 115, 109]),
  })
  // The quote package is not bundled: only the version "latest" names is recorded, from tscircuit's CDN.
  const jscdn = join(repo, "..", "jscdn")
  const quoteManifest = join(jscdn, "@tscircuit/circuit-json-to-jlcpcb-quote", "latest", "package.json")
  mkdirSync(dirname(quoteManifest), { recursive: true })
  writeFileSync(quoteManifest, JSON.stringify({ version: "0.0.9" }))
  const configure = (tscircuit: string) =>
    writeFileSync(
      join(repo, "viewer.json"),
      JSON.stringify({
        into: "public/viewer",
        registry: `file://${registry}`,
        jscdn: `file://${jscdn}`,
        tscircuit,
        manifold: "3.5.1",
        jlcpcbQuote: "latest",
      }),
    )
  const assets = () => {
    const source = readFileSync(join(checkout, "public/viewer/viewer-assets.js"), "utf8")
    // The file is a script; running it is the test that it parses.
    const scope: { TSCIRCUIT_VIEWER_ASSETS?: Record<string, any> } = {}
    new Function("self", source)(scope)
    return scope.TSCIRCUIT_VIEWER_ASSETS!
  }

  configure("latest")
  const built = script("setup", "--no-install")
  assert.equal(built.status, 0, built.stderr)
  const viewer = readFileSync(join(checkout, "public/viewer/runframe.min.js"), "utf8")
  assert.equal(viewer, viewerSource)
  assert.equal(assets().manifoldJs, "export default () => ({})")
  assert.deepEqual([...Buffer.from(assets().manifoldWasmBase64, "base64")], [0, 97, 115, 109])
  assert.deepEqual(assets().versions, { tscircuit: "1.2.3", eval: "0.0.7", manifold: "3.5.1", jlcpcbQuote: "0.0.9" })

  // A release names the tscircuit it bundles, so it asks which one that is.
  const tscircuitVersion = (env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [join(repo, "scripts", "tscircuit-version.ts")], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    })
  assert.equal(tscircuitVersion().stdout.trim(), "1.2.3")

  // A price is not worth a failed build: without the lookup the viewer asks for the newest version itself.
  rmSync(quoteManifest)
  const withoutLookup = script("setup", "--no-install")
  assert.equal(withoutLookup.status, 0, withoutLookup.stderr)
  assert.equal(assets().versions.jlcpcbQuote, null)

  // Generated, so it is neither saved to overlay/ nor treated as unsaved work. The page around it is ours.
  writeFileSync(join(checkout, "public/viewer/frame.html"), "<div id=root></div>")
  assert.equal(script("export").status, 0)
  assert.deepEqual(readdirSync(join(repo, "overlay", "public", "viewer")), ["frame.html"])

  // A RunFrame from before the app could drive it would leave the Circuit tab blank, so it stops the build.
  publishToFakeRegistry(registry, "tscircuit", "1.2.2", {
    "package.json": "{}",
    "dist/browser.min.js": "/* an older RunFrame bundle */",
  })
  configure("1.2.2")
  const tooOld = script("setup", "--no-install")
  assert.notEqual(tooOld.status, 0)
  assert.match(tooOld.stderr, /cannot be used as the circuit viewer/)

  // A release holds each of its builds to the version it names, whatever is newest by then.
  configure("latest")
  const held = { VIEWER_TSCIRCUIT_VERSION: "1.2.3" }
  assert.equal(tscircuitVersion().stdout.trim(), "1.2.2")
  assert.equal(tscircuitVersion(held).stdout.trim(), "1.2.3")
  const heldBuild = spawnSync(process.execPath, [join(repo, "scripts", "setup.ts"), "--no-install"], {
    encoding: "utf8",
    env: { ...process.env, ...held },
  })
  assert.equal(heldBuild.status, 0, heldBuild.stderr)
  assert.equal(assets().versions.tscircuit, "1.2.3")

  // So does one that moved its eval worker, which the viewer's page listens on for autorouter bug reports.
  publishToFakeRegistry(registry, "tscircuit", "1.2.4", {
    "package.json": "{}",
    "dist/browser.min.js": "/* a RunFrame that keeps its worker elsewhere */ runframe_capabilities",
  })
  configure("1.2.4")
  const movedWorker = script("setup", "--no-install")
  assert.notEqual(movedWorker.status, 0)
  assert.match(movedWorker.stderr, /no longer keeps its eval worker/)

  // A package that is not what the registry says it is stops the build too.
  writeFileSync(join(registry, "tscircuit", "1.2.3.tgz"), "not the tarball that was published")
  rmSync(join(repo, ".cache"), { recursive: true, force: true })
  configure("1.2.3")
  const tampered = script("setup", "--no-install")
  assert.notEqual(tampered.status, 0)
  assert.match(tampered.stderr, /does not match the hash the registry lists/)
})
