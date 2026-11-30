import type { AltiumDocumentLink } from "./convertAltium";

export function AltiumProjectFiles(props: {
  documents: readonly AltiumDocumentLink[];
  openFile: (path: string) => void;
}) {
  return (
    <section aria-label="Altium project documents" className="min-h-0 flex-1 overflow-auto p-4">
      <h2 className="mb-2 text-sm font-medium">Project documents</h2>
      {props.documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This project lists no PCB or schematic documents.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {props.documents.map(({ name, path }) => (
            <li key={name}>
              <button
                type="button"
                disabled={path === null}
                onClick={() => {
                  if (path !== null) props.openFile(path);
                }}
                className="w-full break-all rounded-sm px-2 py-2 text-left text-sm hover:bg-muted disabled:opacity-50"
              >
                {name}
                {path === null ? (
                  <span className="ml-2 text-xs text-muted-foreground">Outside workspace</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
