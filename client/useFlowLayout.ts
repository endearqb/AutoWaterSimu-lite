import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { rowStretch } from "./resultGeometry";
import { flowLayout } from "../shared/flow-layout.js";
import { routeHydraulicEdges } from "../shared/flow-routing.js";
import type { Graph } from "./canvasGraph";

type Size = { width: number; height: number };
const objects = ".react-flow__node[data-id], .aw-flow-label[data-edge]";

/** Measure border boxes before viewport transforms. Labels can change after the
 * first paint (fonts, editing, or a different result point) without a model edit. */
function useCanvasSizes(canvas: RefObject<HTMLDivElement | null>, mounted: boolean) {
  const [sizes, setSizes] = useState(() => ({ nodes: new Map<string, Size>(), labels: new Map<string, Size>() }));
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root || !mounted) return;
    const elements = new Set<HTMLElement>();
    const nodes = new Map<string, Size>(), labels = new Map<string, Size>();
    const publish = () => setSizes({ nodes: new Map(nodes), labels: new Map(labels) });
    const observer = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (!elements.has(el)) continue;
        const box = entry.borderBoxSize[0];
        const width = box?.inlineSize ?? el.offsetWidth, height = box?.blockSize ?? el.offsetHeight;
        if (!width || !height) continue;
        const map = el.dataset.edge === undefined ? nodes : labels;
        const id = el.dataset.edge ?? el.dataset.id!;
        const old = map.get(id);
        if (old?.width === width && old.height === height) continue;
        map.set(id, { width, height });
        changed = true;
      }
      if (changed) publish();
    });
    const visit = (node: Node, add: boolean) => {
      if (!(node instanceof Element)) return;
      const update = (el: HTMLElement) => {
        if (add) {
          elements.add(el);
          observer.observe(el, { box: "border-box" });
        } else {
          elements.delete(el);
          observer.unobserve(el);
          if (el.dataset.edge !== undefined) labels.delete(el.dataset.edge);
          else nodes.delete(el.dataset.id!);
        }
      };
      if (node.matches(objects)) update(node as HTMLElement);
      node.querySelectorAll<HTMLElement>(objects).forEach(update);
    };
    visit(root, true);
    const children = new MutationObserver(records => {
      for (const record of records) {
        record.removedNodes.forEach(n => visit(n, false));
        record.addedNodes.forEach(n => visit(n, true));
      }
    });
    children.observe(root, { childList: true, subtree: true });
    return () => { children.disconnect(); observer.disconnect(); };
  }, [canvas, mounted]);
  return sizes;
}

/** `spread`: the result view stretches rows apart when its readings make nodes taller than the drawing's spacing. */
export function useFlowLayout(graph: Graph, canvas: RefObject<HTMLDivElement | null>, active: Graph = graph, spread = false): Graph {
  const sizes = useCanvasSizes(canvas, !!graph.nodes.length);
  return useMemo(() => {
    const k = spread ? rowStretch(active, sizes) : 1;
    const top = Math.min(...active.nodes.map(n => n.position.y));
    const at = (p: { x: number; y: number }) => (k === 1 ? p : { x: p.x, y: top + (p.y - top) * k });
    const placed = k === 1 ? active : { ...active, nodes: active.nodes.map(n => ({ ...n, position: at(n.position) })) };
    const layout = flowLayout(placed, sizes);
    const { positions, routes, portsByNode } = layout;
    const drawings = routeHydraulicEdges(placed, layout, sizes);
    return {
      ...graph,
      // React Flow discards an existing node's handle bounds if a controlled update
      // drops its measured box. Keep it while labels, ports and selections change.
      nodes: graph.nodes.map(n => {
        // React Flow writes rounded dimensions into this object during a resize.
        // Keep the observer's fractional geometry intact when a preview is rejected.
        const measured = sizes.nodes.get(n.id);
        return { ...n, measured: measured && { ...measured }, position: positions.get(n.id) ?? at(n.position),
          data: { ...n.data, __awPortSpace: portsByNode.get(n.id) } };
      }),
      edges: graph.edges.map(e => {
        const r = routes.get(e.id);
        return { ...e, ...(r && {sourceHandle:r.sourceHandle, targetHandle:r.targetHandle, approach:r.approach}), drawing:drawings.get(e.id) };
      }),
    };
  }, [graph, sizes, active, spread]);
}
