/**
 * Naming and layout of the files in patches/.
 *
 * Each patch covers one upstream file and is named after it, so a failed patch
 * says which file needs attention. The text above the diff is a note for
 * people: why tscircuit desktop changes this file. `git apply` ignores it, and
 * `export` keeps it when it rewrites the diff underneath.
 */

export const NOTE_PLACEHOLDER = "TODO: say why tscircuit desktop changes this file."

const DIFF_START = /^diff --git /m

export const legacyPatchFileName = (path: string): string =>
  path.replaceAll("/", "__") + ".patch"

/**
 * An underscore before another underscore or a slash could start a false
 * separator. Escape it and the escape marker, leaving names like
 * apps__web__src__routes___chat.tsx.patch unchanged.
 */
export function patchFileName(upstreamPath: string): string {
  const escaped = upstreamPath.replaceAll("%", "%25").replace(/_(?=[_/])/g, "%5F")
  return legacyPatchFileName(escaped)
}

/** Decode the separators before restoring literal underscores and percents. */
export function upstreamPathOf(fileName: string): string {
  const path = fileName.replace(/\.patch$/, "").replaceAll("__", "/")
  return path.replaceAll("%5F", "_").replaceAll("%25", "%")
}

/** The human note above the diff, without surrounding blank lines. */
export function readNote(patchText: string): string {
  const start = patchText.search(DIFF_START)
  return (start === -1 ? patchText : patchText.slice(0, start)).trim()
}

export function composePatch(note: string, diff: string): string {
  // Only newlines are trimmed from the end of the diff. A hunk can end with a
  // blank context line, which is a single space; removing it corrupts the patch.
  return `${note.trim() || NOTE_PLACEHOLDER}\n\n${diff.replace(/\n+$/, "")}\n`
}

export const hasPlaceholderNote = (patchText: string): boolean =>
  readNote(patchText).includes(NOTE_PLACEHOLDER)
