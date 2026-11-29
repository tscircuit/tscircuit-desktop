export const ALTIUM_EXTENSIONS = ["pcbdoc", "schdoc", "prjpcb"] as const;

export function altiumExtension(path: string) {
  const suffix = path.slice(path.lastIndexOf(".")).toLowerCase();
  return ALTIUM_EXTENSIONS.find((extension) => suffix === `.${extension}`);
}
