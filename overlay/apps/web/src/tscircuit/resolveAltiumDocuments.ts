import type { AltiumDocumentLink } from "./convertAltium";
import type { ProjectReader } from "./projectFsMap";

export async function resolveAltiumDocuments(
  documents: readonly AltiumDocumentLink[],
  list: ProjectReader["list"],
): Promise<AltiumDocumentLink[]> {
  const directories = new Map<string, ReturnType<ProjectReader["list"]>>();
  const resolve = async (path: string): Promise<string | null> => {
    const parts = path.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) return null;
    let directory = "";
    for (const [index, part] of parts.entries()) {
      let pending = directories.get(directory);
      if (!pending) {
        pending = list(directory);
        directories.set(directory, pending);
      }
      const listing = await pending;
      if (!listing) return null;
      const candidate = directory ? `${directory}/${part}` : part;
      const kind = index === parts.length - 1 ? "file" : "directory";
      const entries = listing.entries.filter((entry) => entry.kind === kind);
      const exact = entries.find((entry) => entry.path === candidate);
      if (exact) {
        directory = exact.path;
      } else {
        if (listing.truncated) return null;
        const matches = entries.filter(
          (entry) => entry.path.toLowerCase() === candidate.toLowerCase(),
        );
        if (matches.length !== 1) return null;
        directory = matches[0]!.path;
      }
    }
    return directory;
  };
  return Promise.all(
    documents.map(async (document) => ({
      ...document,
      path: document.path === null ? null : ((await resolve(document.path)) ?? document.path),
    })),
  );
}
