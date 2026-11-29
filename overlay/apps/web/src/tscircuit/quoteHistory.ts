import * as Schema from "effect/Schema";
import { CircuithubQuoteResult } from "@t3tools/contracts";

const QUOTE_HISTORY_DIRECTORY = ".circuithub-quotes";
export const SavedQuote = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9-]+$/)),
  savedAt: Schema.String,
  sourceFile: Schema.String,
  sourceHash: Schema.NullOr(Schema.String),
  workspace: Schema.String,
  projectTitle: Schema.String,
  exportClassification: Schema.String,
  result: CircuithubQuoteResult,
});
export type SavedQuote = typeof SavedQuote.Type;
const decodeSavedQuote = Schema.decodeUnknownSync(SavedQuote);
const encodeSavedQuote = Schema.encodeSync(SavedQuote);
export interface QuoteHistoryStore {
  load: () => Promise<readonly SavedQuote[]>;
  save: (record: SavedQuote) => Promise<void>;
}
interface QuoteHistoryFiles {
  list: (
    directory: string,
  ) => Promise<{ readonly paths: readonly string[]; readonly truncated: boolean }>;
  read: (path: string) => Promise<string>;
  write: (path: string, contents: string) => Promise<void>;
}

/** One immutable file per result prevents concurrent tabs from overwriting an index or older quotes. */
export function createQuoteHistoryStore(files: QuoteHistoryFiles): QuoteHistoryStore {
  return {
    async load() {
      const root = await files.list("");
      if (root.truncated)
        throw new Error("Project file listing is incomplete; saved quotes could not be loaded.");
      if (!root.paths.includes(QUOTE_HISTORY_DIRECTORY)) return [];
      const listing = await files.list(QUOTE_HISTORY_DIRECTORY);
      if (listing.truncated) throw new Error("Quote history listing is incomplete.");
      const paths = listing.paths.filter((path) =>
        /^\.circuithub-quotes\/[a-zA-Z0-9-]+\.json$/.test(path),
      );
      const records: SavedQuote[] = [];
      for (let offset = 0; offset < paths.length; offset += 8) {
        const batch = await Promise.all(
          paths.slice(offset, offset + 8).map(async (path) => {
            const text = await files.read(path);
            if (text.length > 4_000_000) throw new Error("A saved quote is too large to load.");
            const record = decodeSavedQuote(JSON.parse(text));
            if (path !== `${QUOTE_HISTORY_DIRECTORY}/${record.id}.json`)
              throw new Error("A saved quote has an invalid identifier.");
            return record;
          }),
        );
        records.push(...batch);
      }
      return records.toSorted((a, b) => b.savedAt.localeCompare(a.savedAt));
    },
    async save(record) {
      // Encode only declared quote fields. Account sessions and tokens are never part of this schema.
      const contents = JSON.stringify(encodeSavedQuote(record), null, 2) + "\n";
      await files.write(`${QUOTE_HISTORY_DIRECTORY}/${record.id}.json`, contents);
    },
  };
}
