import type { Rect } from "@xyflow/react";

/** Measure in flow coordinates, independent of the current zoom. */
function measureFlow(host: HTMLElement) {
  const viewport = host.querySelector<HTMLElement>(".react-flow__viewport");
  if (!viewport?.clientWidth || !viewport.clientHeight) return;
  const origin = viewport.getBoundingClientRect();
  const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a;
  if (!(zoom > 0)) return;
  const units = (v: number) => Math.round(v / zoom * 100) / 100;
  function measure(el: Element): Rect {
    const r = el.getBoundingClientRect();
    return { x: units(r.left - origin.left), y: units(r.top - origin.top), width: units(r.width), height: units(r.height) };
  }
  return { viewport, measure };
}

/** A return can run outside every node. Measure only on fit, including labels
 * hidden at low zoom so zooming back in cannot uncover a clipped reading. */
export function drawingBounds(host: HTMLElement, nodes: Rect): Rect {
  const flow = measureFlow(host);
  if (!flow) return nodes;
  let left = nodes.x, top = nodes.y, right = left + nodes.width, bottom = top + nodes.height;
  function include(b: Rect) {
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  for (const el of flow.viewport.querySelectorAll(".react-flow__edge[data-id], .aw-flow-label[data-edge], [data-zone-id]")) {
    include(flow.measure(el));
    if (el.hasAttribute("data-zone-id") && el.parentElement) include(flow.measure(el.parentElement));
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
