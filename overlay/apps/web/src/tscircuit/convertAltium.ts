import { altiumExtension } from "@t3tools/shared/altium";
import { convertAltiumDocumentToCircuitJson } from "altium-to-circuit-json";
import { AltiumPrjPcb, decodeAltiumText, parseAltiumFile } from "altiumts";

export type AltiumDocumentLink = { name: string; path: string | null };

function resolveDocumentPath(project: string, name: string): string | null {
  if (/^[\\/]|^[a-z]:|[\0:]/i.test(name)) return null;
  const directory = project.split("/").slice(0, -1);
  for (const part of name.replaceAll("\\", "/").split("/")) {
    if (part === "..") {
      if (directory.pop() === undefined) return null;
    } else if (part && part !== ".") {
      directory.push(part);
    }
  }
  return directory.join("/");
}

export function convertAltium(path: string, buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const { document, detection } = parseAltiumFile(bytes);
  const source = detection.container === "cfb" ? null : decodeAltiumText(bytes).text;
  const extension = altiumExtension(path);
  if (extension === "prjpcb" && document instanceof AltiumPrjPcb) {
    const links: AltiumDocumentLink[] = [];
    for (const name of new Set(document.documents.map((entry) => entry.path))) {
      const type = altiumExtension(name);
      if (type === "pcbdoc" || type === "schdoc") {
        links.push({ name, path: resolveDocumentPath(path, name) });
      }
    }
    return { documents: links, source, json: null };
  }
  if (
    (extension === "pcbdoc" && detection.documentKind === "pcb-document") ||
    (extension === "schdoc" && detection.documentKind === "schematic-document")
  ) {
    return {
      documents: null,
      source,
      json: JSON.stringify(convertAltiumDocumentToCircuitJson(document)),
    };
  }
  throw new Error(`${path} contains a different Altium document type (${detection.documentKind}).`);
}
