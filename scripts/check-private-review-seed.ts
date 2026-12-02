import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { repoRoot } from "./lib/paths.ts"
import { privateReviewHome } from "./lib/private-review.ts"

const database = new DatabaseSync(join(repoRoot, ".cache", "preview-state.sqlite"), { readOnly: true })
try {
  const projects = database.prepare("SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL").all()
  if (projects.length === 0) throw new Error("The private preview seed has no projects.")
  for (const project of projects) {
    if (typeof project.workspace_root !== "string" || !project.workspace_root.startsWith(`${privateReviewHome}/`)) {
      throw new Error("The preview seed's project path is outside the private workspace mount.")
    }
  }
  console.log(`Verified ${projects.length} seeded project path inside the private workspace mount.`)
} finally {
  database.close()
}
