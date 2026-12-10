/** tscircuit batch: the right-panel tab that lists every device in the project. */
export interface BatchSurface {
  id: "batch";
  kind: "batch";
}

export const batchSurface = (): BatchSurface => ({ id: "batch", kind: "batch" });
