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
  const thread = Array.isArray(threads)
    ? threads.find((item) => item?.title === threadTitle)
    : undefined
  const threadId = thread?.threadId
  if (typeof environmentId !== "string" || !/^[\w-]+$/.test(environmentId) ||
      typeof threadId !== "string" || !/^[\w:-]+$/.test(threadId)) {
    throw new Error("The seeded review thread is unavailable.")
  }
  return `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}?panel=order`
}
