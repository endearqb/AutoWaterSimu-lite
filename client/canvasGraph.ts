// React Flow nodes and edges for a saved process graph, shared by the model canvas and the
// result canvas. Hydraulic bands take their width from the flow; transfer lines are laid beside
// the bands between the same two nodes.
import type { Edge, Node, XYPosition } from "@xyflow/react";
import { BAND_MIN, bandWidth, type HydraulicDrawing } from "./edgeGeometry";

export type GraphNode = { volume_mode?: "fixed" | "variable"; forcing?:{source:{name:string};times_h:number[]}; id: string; type: string; position: XYPosition; data: Record<string, unknown> };
export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  approach?: number;
  drawing?: HydraulicDrawing;
  data?: {
    kind?: string;
    flow_rate?: number | string;
    flow_rule?: string;
    concentration_transform?: Record<string, { a?: unknown; b?: unknown }>;
    group?: string;
    parameters?: Record<string, number>;
  };
};
/** A named group of nodes drawn behind them on the canvas; it never reaches a run. */
export type Zone = { id: string; label: string; color: string; node_ids: string[] };
export type Graph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  ui_state?: { zones?: Zone[]; layout_hints?: Record<string, XYPosition | null>; composites?: import("./CompositeEditor").Composite[]; vocabulary?: { preset?: string; words?: Record<string, string> } };
  metadata?: {
    quantity_kinds?: import("./QuantityKinds").QuantityKind[];
    transfer_groups?: Record<string, { flux_g_h?: Record<string, unknown> }>;
    transfer_display?: Record<string, TransferDisplay>;
    calculationParameters?: Record<string, unknown>;
  };
};
/** Names a person reads for a shared transfer definition, kept beside it in metadata. */
export type TransferDisplay = {
  label?: string;
  names?: Record<string, string>;
  units?: Record<string, string>;
  values?: Record<string, Record<string, string>>;
};

export const isTransfer = (e: GraphEdge) => e.data?.kind === "transfer";
const pairOf = (e: GraphEdge) => JSON.stringify([e.source, e.target].sort());
function configuredFlow(e: GraphEdge) {
  const v = e.data?.flow_rate;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function canvasNodes(g: Graph, selected: string | readonly string[] | null, extra?: (n: GraphNode) => Record<string, unknown>): Node[] {
  return g.nodes.map((n) => {
    const ports: Partial<Record<"source" | "target", (string | null)[]>> = {};
    for (const kind of ["source", "target"] as const) {
      const ids = [
        ...new Set(g.edges.filter((e) => e[kind] === n.id).map((e) => (kind === "source" ? e.sourceHandle : e.targetHandle) ?? null)),
      ];
      if (ids.length) ports[kind] = ids;
    }
    return { ...n, selected: typeof selected === "string" ? n.id === selected : !!selected?.includes(n.id), data: { ...n.data, __awPorts: ports, ...extra?.(n) } };
  });
}

export function canvasEdges(
  g: Graph,
  {
    selected,
    compact,
    flowOf = configuredFlow,
    extra,
  }: {
    selected: string | null;
    compact: boolean;
    flowOf?: (e: GraphEdge) => number | null;
    extra?: (e: GraphEdge) => Record<string, unknown>;
  },
): Edge[] {
  // Hydraulic edges sharing two nodes spread their labels; transfer lines carry no standing label.
  const hydraulic = g.edges.filter((e) => !isTransfer(e));
  const hydraulicById = new Map(hydraulic.map(e => [e.id,e]));
  const transferPairs = new Set(g.edges.filter(isTransfer).map(pairOf));
  const maxFlow = Math.max(0, ...hydraulic.map((e) => flowOf(e) ?? 0));
  const band = new Map(hydraulic.map((e) => [e.id, bandWidth(flowOf(e), maxFlow)]));
  const pairs = new Map<string, GraphEdge[]>();
  for (const edge of hydraulic) {
    const pair = pairOf(edge);
    if (!pairs.has(pair)) pairs.set(pair, []);
    pairs.get(pair)?.push(edge);
  }
  const labelPositions = new Map<string, number>();
  for (const siblings of pairs.values()) {
    if (siblings.length < 2) continue;
    siblings.forEach((edge, index) => {
      // Use a common direction for the pair even when one edge is a return flow.
      const fraction = 0.18 + (0.64 * index) / (siblings.length - 1);
      labelPositions.set(edge.id, edge.source > edge.target ? 1 - fraction : fraction);
    });
  }
  const extraData = new Map(g.edges.map(e => [e.id,extra?.(e)]));
  const inflows = new Map<string, GraphEdge[]>(), outflows = new Map<string, GraphEdge[]>();
  for (const edge of hydraulic) {
    if (extraData.get(edge.id)?.__awDiff === "gone") continue;
    for (const [id, map] of [[edge.source,outflows],[edge.target,inflows]] as const) {
      if (!map.has(id)) map.set(id,[]);
      map.get(id)!.push(edge);
    }
  }
  const types = new Map(g.nodes.map(n => [n.id,n.type]));
  const names = new Map(g.nodes.map(n => [n.id,String(n.data.label || n.id)]));
  const linear = (id: string) => inflows.get(id)?.length === 1 && outflows.get(id)?.length === 1;
  const repeats = new Set<string>();
  for (const edge of hydraulic) {
    if (extraData.get(edge.id)?.__awDiff === "gone") continue;
    if (!linear(edge.source) || !linear(edge.target) || types.get(edge.source) === "input" || types.get(edge.target) === "output") continue;
    const previous = inflows.get(edge.source)![0], flow = flowOf(edge);
    const comparison = extraData.get(edge.id)?.flowB;
    if (flow != null && flow > 0 && flow === flowOf(previous) &&
        (comparison === undefined || (typeof comparison === "number" && comparison > 0)) &&
        comparison === extraData.get(previous.id)?.flowB) repeats.add(edge.id);
  }
  // A closed series with identical values still needs one visible reading.
  const visited = new Set<string>();
  for (const first of repeats) {
    if (visited.has(first)) continue;
    const chain = new Set<string>();
    let id: string | undefined = first;
    while (id && repeats.has(id) && !visited.has(id)) {
      visited.add(id); chain.add(id);
      const edge: GraphEdge = hydraulicById.get(id)!;
      id = outflows.get(edge.target)?.[0].id;
    }
    if (id && chain.has(id)) repeats.delete(id);
  }
  return g.edges.map((e) => {
    const common = { ...e, type: "editable", selected: e.id === selected };
    if (!isTransfer(e)) {
      const flow = flowOf(e);
      const comparison = extraData.get(e.id)?.flowB;
      const reading = flow == null ? "未设流量" : flow + " m³/h";
      return {
        ...common,
        ariaLabel: names.get(e.source) + " → " + names.get(e.target) + "，" + reading +
          (comparison === undefined ? "" : "，对比 " + (comparison == null ? "无数据" : comparison + " m³/h")),
        data: {
          ...e.data,
          flow: flowOf === configuredFlow ? e.data?.flow_rate : flowOf(e),
          compactFlow: compact,
          labelPosition: labelPositions.get(e.id),
          approach: e.approach,
          drawing: e.drawing,
          repeatedFlow: repeats.has(e.id),
          band: band.get(e.id),
          avoidCenter: transferPairs.has(pairOf(e)),
          ...extraData.get(e.id),
        },
      };
    }
    const components = Object.keys(g.metadata?.transfer_groups?.[e.data?.group ?? ""]?.flux_g_h ?? {});
    return {
      ...common,
      zIndex: 1,
      data: {
        ...e.data,
        transferLabel: [e.data?.group || "传质", components.join("、")].filter(Boolean).join(" · "),
        lanes: (pairs.get(pairOf(e)) ?? []).map((h) => ({
          source: h.source,
          target: h.target,
          sourceHandle: h.sourceHandle,
          targetHandle: h.targetHandle,
          width: band.get(h.id) ?? BAND_MIN,
        })),
        ...extraData.get(e.id),
      },
    };
  });
}
