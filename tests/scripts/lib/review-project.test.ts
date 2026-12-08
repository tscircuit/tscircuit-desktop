import assert from "node:assert/strict"
import test from "node:test"
import { reviewProjectPath } from "../../../scripts/lib/review-project.ts"

test("review previews open the seeded circuit thread in the current runtime", () => {
  const input = {
    descriptor: { environmentId: "runtime-environment" },
    threads: [{ threadId: "mcp:seeded-thread", title: "Circuit review" }],
    threadTitle: "Circuit review",
  }
  assert.equal(reviewProjectPath(input), "/runtime-environment/mcp%3Aseeded-thread?panel=order")
  for (const descriptor of [null, {}, { environmentId: "../other" }]) {
    assert.throws(() => reviewProjectPath({ ...input, descriptor }))
  }
  for (const threads of [null, [], [{ title: "Another thread", threadId: "other" }],
    [{ title: "Circuit review", threadId: "//other" }]]) {
    assert.throws(() => reviewProjectPath({ ...input, threads }))
  }
})
