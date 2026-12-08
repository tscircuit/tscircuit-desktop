export function reviewProjectPath({
  descriptor,
  threads,
  threadTitle,
}: {
  descriptor: unknown
  threads: unknown
  threadTitle: string
}) {
  const environmentId = descriptor && typeof descriptor === "object" &&
    "environmentId" in descriptor ? descriptor.environmentId : undefined
  if (typeof environmentId !== "string" || !/^[\w-]+$/.test(environmentId) ||
      !Array.isArray(threads)) {
    throw new Error("The seeded review thread is unavailable.")
  }
  const thread = threads.find((item) => item?.title === threadTitle)
  if (!thread) return null
  const threadId = thread.threadId
  if (typeof threadId !== "string" || !/^[\w:-]+$/.test(threadId)) {
    throw new Error("The seeded review thread is unavailable.")
  }
  return `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}?panel=order`
}
