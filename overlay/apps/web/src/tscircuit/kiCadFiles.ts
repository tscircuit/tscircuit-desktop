import { kiCadExtension } from "@t3tools/shared/kicad";
import type { ProjectFsMap } from "./projectFsMap";

export async function readKiCadFiles(
  path: string,
  read: (path: string) => Promise<string | null>,
): Promise<ProjectFsMap> {
  const source = await read(path);
  if (source === null) throw new Error(`Couldn’t find ${path}.`);
  const files: ProjectFsMap = { [path]: source };
  if (kiCadExtension(path) !== "kicad_pro") return files;
  const stem = path.slice(0, path.lastIndexOf("."));
  const companions = [`${stem}.kicad_pcb`, `${stem}.kicad_sch`];
  const contents = await Promise.all(companions.map(read));
  for (const [index, name] of companions.entries()) {
    const content = contents[index];
    if (content != null) files[name] = content;
  }
  return files;
}
