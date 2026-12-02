import { isRecord } from "./orderRequest";

type Element = Record<string, unknown>;

function point(value: unknown): value is { x: number; y: number } {
  return isRecord(value) && typeof value.x === "number" && typeof value.y === "number";
}

function indexed(elements: Element[]) {
  const result = new Map<string, Element>();
  for (const element of elements) {
    const id = element[String(element.type) + "_id"];
    if (typeof id === "string") result.set(String(element.type) + ":" + id, element);
  }
  return result;
}

/** Notes are added only to the read-only viewer copy, in the board's own coordinates. */
export function highlightBuild(current: string, previous: string): string {
  const elements: Element[] = JSON.parse(current);
  const before = indexed(JSON.parse(previous));
  const after = indexed(elements);
  const notes: Element[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const next = after.get(key);
    if (old && next && JSON.stringify(old) === JSON.stringify(next)) continue;
    const item = next ?? old;
    if (!item) continue;
    const type = String(item.type);
    const pcb = type.startsWith("pcb_");
    if (!pcb && !type.startsWith("schematic_")) continue;
    const color = !old ? "#26cc87" : !next ? "#fa7588" : "#ffb940";
    const points = [...(Array.isArray(item.route) ? item.route : []),
      ...(Array.isArray(item.edges) ? item.edges.flatMap((edge: unknown) =>
        isRecord(edge) ? [edge.from, edge.to] : []) : [])].filter(point);
    const center = point(item.center) ? item.center : point(item) ? item : null;
    let x = center?.x ?? 0;
    let y = center?.y ?? 0;
    let width = typeof item.width === "number" ? item.width : 0;
    let height = typeof item.height === "number" ? item.height : 0;
    if (points.length) {
      let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
      for (const p of points) {
        left = Math.min(left, p.x); right = Math.max(right, p.x);
        bottom = Math.min(bottom, p.y); top = Math.max(top, p.y);
      }
      x = (left + right) / 2; y = (bottom + top) / 2;
      width = right - left; height = top - bottom;
    } else if (!center) continue;
    const note = pcb ? "pcb_note_rect" : "schematic_rect";
    const pad = pcb ? 0.45 : 0.12;
    notes.push({
      type: note, [note + "_id"]: "timeline:" + key,
      center: { x, y }, width: width + pad, height: height + pad,
      layer: item.layer === "bottom" ? "bottom" : "top", rotation: 0,
      schematic_sheet_id: item.schematic_sheet_id, subcircuit_id: item.subcircuit_id,
      stroke_width: pad / 3, has_stroke: true, is_filled: false, color,
      is_dashed: !next, is_stroke_dashed: !next,
    });
  }
  return notes.length ? JSON.stringify([...elements, ...notes]) : current;
}
