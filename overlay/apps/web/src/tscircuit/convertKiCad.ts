import { kiCadExtension } from "@t3tools/shared/kicad";
import {
  KicadFootprintToCircuitJsonConverter,
  KicadSymbolToCircuitJsonConverter,
  KicadToCircuitJsonConverter,
} from "kicad-to-circuit-json";

export interface KiCadInput {
  readonly path: string;
  readonly files: Record<string, string>;
}

export function convertKiCad({ path, files }: KiCadInput) {
  const extension = kiCadExtension(path);
  if (extension === "kicad_pro" && Object.keys(files).length === 1) {
    throw new Error(
      "Open a board or schematic, or place it beside this project with the same base name.",
    );
  }
  const converter =
    extension === "kicad_mod"
      ? new KicadFootprintToCircuitJsonConverter()
      : extension === "kicad_sym"
        ? new KicadSymbolToCircuitJsonConverter()
        : new KicadToCircuitJsonConverter();
  for (const [name, content] of Object.entries(files)) {
    // The converter selects its parser by a case-sensitive suffix.
    converter.addFile(name.toLowerCase(), content);
  }
  converter.runUntilFinished();
  const rootSheets = new Set<string>();
  if (extension === "kicad_pcb" && converter instanceof KicadToCircuitJsonConverter) {
    for (const footprint of converter.ctx?.kicadPcb?.footprints ?? []) {
      // A root-sheet symbol has only its own UUID in the KiCad schematic path.
      if (footprint.sheetfile && /^\/[^/]+$/.test(footprint.path?.value ?? "")) {
        rootSheets.add(footprint.sheetfile);
      }
    }
  }
  const [rootSheet] = rootSheets;
  return {
    json: JSON.stringify(converter.getOutput()),
    rootSchematic: rootSheets.size === 1 ? (rootSheet ?? null) : null,
  };
}
