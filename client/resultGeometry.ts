import type { Graph } from "./canvasGraph";

/**
 * Uniform vertical stretch of a drawing whose measured nodes cover the node below them. Result readings (A → B,
 * the difference and two bars) make nodes taller than the model drawing allowed for; stretching every y about the
 * top keeps the drawing's shape. Nodes less than half a node apart share a row, which stretching cannot separate.
 */
export function rowStretch(graph: Graph, sizes: { nodes: Map<string, { width: number; height: number }> }, gap = 12) {
  const boxes = graph.nodes.flatMap(n => {
    const size = sizes.nodes.get(n.id);
    return size ? [{ x: n.position.x, y: n.position.y, width: size.width, height: size.height }] : [];
  });
  let stretch = 1;
  for (const a of boxes) {
    for (const b of boxes) {
      const dy = b.y - a.y;
      if (dy < a.height / 2 || a.x >= b.x + b.width || b.x >= a.x + a.width) continue;
      stretch = Math.max(stretch, (a.height + gap) / dy);
    }
  }
  return Math.min(stretch, 3);
}
