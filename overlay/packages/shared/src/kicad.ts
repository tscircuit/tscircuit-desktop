/** Native design formats that Desktop can preview with kicad-to-circuit-json. */
export const KICAD_EXTENSIONS = [
  "kicad_pcb",
  "kicad_sch",
  "kicad_mod",
  "kicad_sym",
  "kicad_pro",
] as const;

export function kiCadExtension(path: string) {
  const suffix = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return path.includes(".")
    ? KICAD_EXTENSIONS.find((extension) => extension === suffix)
    : undefined;
}
