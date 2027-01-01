// What an agent's pending model proposal would do, drawn on the canvas and listed on its card.
// The host applies the same operations to a private copy; this only reads them to show the
// result, so a mismatch can never change the project.
import { addableNodeLabels, componentFields, componentMeasures, componentUnit, editDocument, volumeModeLabels, zonesOf } from "../shared/document.js";
import { applyFlowLayout } from "../shared/flow-layout.js";
import { compositeFormula, compositesOf } from "../shared/composites.js";
import { nodeKindLabels, presetOf, vocabularyKeys, wordsOf } from "../shared/vocabulary.js";
import type { Graph, GraphEdge, GraphNode, TransferDisplay, Zone } from "./canvasGraph";
import type { ZoneView } from "./ZoneLayer";
import { num, numText, prettyExpr, settingNames, settingValue } from "./readable";
import { classLabel, type ComponentField } from "./componentField";

export type Diff = "add" | "mod" | "gone";
export type TopologyOp = {
  kind: string;
  id: string;
  type?: string;
  label?: string;
  volume?: number;
  volume_mode?: GraphNode["volume_mode"];
  x?: number;
  y?: number;
  source?: string;
  target?: string;
  flow_rate?: number;
  settings?: Record<string,unknown>;
  rule?:string;
  start_index?:number;
  end_index?:number;
  previous?:string;
  series?: {source:{name:string;sha256:string};points:number;end_h:number};
  component?: string;
  formula?: string;
  group?: string;
  definition?: Definition;
  display?: TransferDisplay;
  parameters?: Record<string, number>;
  prior?: {fields?: ComponentField[]};
  fields?: ComponentField[];
  kinds?:import("./QuantityKinds").QuantityKind[];
  converted?:Record<string,{value:number;unit:string}>;
  rate_units?: Record<string,string>;
  impact?: {from:string;to:string;components:string[];initials:string[];edges:string[];bindings:string[];inlets:string[]}[];
  filled?: {node:string;components:string[]}[];
  values?: Record<string, number | null>;
  units?: Record<string, string>;
  node_ids?: string[];
  color?: string;
  unit?: string;
  terms?: { component: string; coefficient: number | string; unit?: string }[];
  preset?: string;
  words?: Record<string, string>;
};
type Definition = { parameters: Record<string, number>; edge_parameters: string[]; bindings: Record<string,{at:string; weights:Record<string, number>}>; definitions: {name:string; expr:string}[]; flux_g_h:Record<string,string> };
export type FieldChange = {
  object_type: string;
  object_id: string;
  field: string;
  component?: string;
  old_value?: unknown;
  value: unknown;
  unit?: string;
};
export type Row = {
  /** Canvas objects the row is about; the first one is highlighted when the row is chosen. */
  ids: string[];
  diff: Diff;
  verb: string;
  what: string;
  /** The symbol a definition uses for the item, shown beside its name. */
  sym?: string;
  sub?: string;
  from?: string;
  to: string;
  unit?: string;
  mono?: boolean;
  /** The exact value when `to` was rounded. */
  full?: string;
  /** Detail folded under the row. */
  more?: { summary: string; items: { name: string; sym?: string; value: string }[] };
};
export type Group = { title: string; note?: string; rows: Row[] };
export type Mark = { diff: Diff; was?: string; tag?: string };
export type Overlay = { graph: Graph; nodes: Record<string, Mark>; edges: Record<string, Diff>; zones: ZoneView[] };
export type LayoutPatch = {
  nodes: { id: string; x: number; y: number }[];
  edges: { id: string; sourceHandle: string; targetHandle: string }[];
};

const fieldNames: Record<string, string> = { volume: "池容", flow_rate: "流量" };
const show = numText;
const reviewsPorts = (topology: TopologyOp[]) => topology.some(op => ["arrange_layout", "add_node", "add_edge", "reconnect_edge"].includes(op.kind));

function fieldName(c: FieldChange) {
  if (c.field === "concentration") return c.component ?? "浓度";
  if (c.field === "a") return (c.component ? c.component + " " : "") + "倍率 a";
  if (c.field === "b") return (c.component ? c.component + " " : "") + "偏移 b";
  return fieldNames[c.field] ?? c.field;
}

/** The project with the proposal laid over it: added objects appear, removed ones stay faint. */
export function overlay(g: Graph, topology: TopologyOp[] = [], changes: FieldChange[] = [], layout?: LayoutPatch): Overlay {
  const nodes: GraphNode[] = g.nodes.map((n) => ({ ...n, data: { ...n.data } }));
  const edges: GraphEdge[] = g.edges.map((e) => ({ ...e, data: { ...e.data } }));
  const hints = { ...g.ui_state?.layout_hints };
  const nodeMarks: Record<string, Mark> = {};
  const edgeMarks: Record<string, Diff> = {};
  const node = (id: string) => nodes.find((n) => n.id === id);
  const edge = (id: string) => edges.find((e) => e.id === id);
  const mark = (id: string, diff: Diff, extra: Partial<Mark> = {}) => {
    const old = nodeMarks[id];
    nodeMarks[id] = { ...old, ...extra, diff: old?.diff === "add" ? "add" : diff };
  };
  for (const op of topology) {
    switch (op.kind) {
      case "add_node":
        hints[op.id] = { x: op.x ?? 0, y: op.y ?? 0 };
        nodes.push({
          id: op.id,
          type: op.type ?? "tank",
          position: { x: op.x ?? 0, y: op.y ?? 0 },
          data: { label: op.label, volume: op.volume },
        });
        mark(op.id, "add");
        break;
      case "slice_forcing": case "import_forcing": case "clear_forcing":
        mark(op.id,"mod",{tag:wordsOf(g).inlet+"时间序列"});
        break;
      case "set_volume_mode": {
        const n = node(op.id);
        if (n && op.volume_mode) {
          n.volume_mode = op.volume_mode;
          mark(n.id, "mod", {tag: volumeModeLabels[op.volume_mode]});
        }
        break;
      }
      case "set_flow_rule": {
        const e=edge(op.id);
        if(e) { e.data={...e.data,flow_rule:op.rule,...(op.flow_rate!=null?{flow_rate:op.flow_rate}:{})}; edgeMarks[op.id]="mod"; }
        break;
      }
      case "rename_node": {
        const n = node(op.id);
        if (!n) break;
        const was = String(n.data.label ?? n.id);
        n.data.label = op.label;
        mark(op.id, "mod", { was: nodeMarks[op.id]?.was ?? was });
        break;
      }
      case "convert_node": {
        const n = node(op.id);
        if (n) {
          n.type = "udm";
          mark(op.id, "mod", { tag: "转为 " + addableNodeLabels.udm });
        }
        break;
      }
      case "fill_missing_initials":
        for (const r of op.filled ?? []) {
          const n = node(r.node);
          if (n) for (const k of r.components) n.data[k]=op.values?.[k];
          mark(r.node,"mod",{tag:"填写初值"});
        }
        break;
      case "set_initials": {
        const n = node(op.id);
        if (n) {
          Object.assign(n.data, op.values, Object.fromEntries(Object.entries(op.converted ?? {}).map(([k,v])=>[k,v.value])));
          if (op.volume !== undefined) n.data.volume = op.volume;
          mark(op.id, "mod", { tag: "节点初值" });
        }
        break;
      }
      case "move_node": {
        const n = node(op.id);
        if (!n) break;
        if (n.position.x !== op.x || n.position.y !== op.y) hints[n.id] = null;
        n.position = { x: op.x ?? n.position.x, y: op.y ?? n.position.y };
        mark(op.id, "mod");
        break;
      }
      case "delete_node":
        delete hints[op.id];
        mark(op.id, "gone");
        for (const e of edges) if (e.source === op.id || e.target === op.id) edgeMarks[e.id] = "gone";
        break;
      case "add_edge":
        edges.push({ id: op.id, source: op.source ?? "", target: op.target ?? "", data: { flow_rate: op.flow_rate } });
        edgeMarks[op.id] = "add";
        break;
      case "add_transfer":
      case "add_transfer_instance":
        edges.push({ id: op.id, source: op.source ?? "", target: op.target ?? "", data: { kind: "transfer", group: op.group ?? op.component, parameters:op.parameters } });
        edgeMarks[op.id] = "add";
        break;
      case "reconnect_edge": {
        const e = edge(op.id);
        if (!e) break;
        // The old route stays faint; the new one is drawn beside it.
        const moved = { ...e, id: e.id + "→", source: op.source ?? e.source, target: op.target ?? e.target,
          sourceHandle: op.source === e.source ? e.sourceHandle : null, targetHandle: op.target === e.target ? e.targetHandle : null };
        edgeMarks[e.id] = "gone";
        edges.push(moved);
        edgeMarks[moved.id] = "add";
        break;
      }
      case "delete_edge":
        edgeMarks[op.id] = "gone";
        break;
      case "transfer_formula":
        edgeMarks[op.id] ??= "mod";
        break;
    }
  }
  // A changed node carries its first new value on the canvas, and a count of the rest.
  const proposedEdge = (id: string) => edgeMarks[id] === "gone" && edgeMarks[id + "→"] === "add" ? id + "→" : id;
  if (layout) applyFlowLayout({ nodes, edges }, {
    nodes: layout.nodes, edges: layout.edges.map(e => ({ ...e, id: proposedEdge(e.id) })),
  });
  for (const n of layout?.nodes ?? []) if (!nodeMarks[n.id]) mark(n.id, "mod");
  if (reviewsPorts(topology))
    for (const e of layout?.edges ?? []) edgeMarks[proposedEdge(e.id)] ??= "mod";
  const perNode = new Map<string, FieldChange[]>();
  for (const c of changes) {
    if (c.object_type === "edge") {
      const id = proposedEdge(c.object_id);
      edgeMarks[id] ??= "mod";
      const e = edge(id);
      if (e && c.field === "flow_rate" && typeof c.value === "number") e.data = { ...e.data, flow_rate: c.value };
    } else {
      perNode.set(c.object_id, [...(perNode.get(c.object_id) ?? []), c]);
      const n = node(c.object_id);
      if (n && c.field === "volume") n.data.volume = c.value;
    }
  }
  for (const [id, [c, ...rest]] of perNode) {
    const tag =
      fieldName(c) + " " + show(c.old_value) + " → " + show(c.value) + (c.unit ? " " + c.unit : "") +
      (rest.length ? " 等 " + (rest.length + 1) + " 项" : "");
    mark(id, "mod", { tag });
  }
  return { graph: { ...g, nodes, edges, ui_state: { ...g.ui_state, layout_hints: hints } },
    nodes: nodeMarks, edges: edgeMarks, zones: zoneOverlay(g, nodes, topology, nodeMarks) };
}

/** Zones as the proposal leaves them, each marked with what changes; dissolved ones stay faint. */
function zoneOverlay(g: Graph, nodes: GraphNode[], topology: TopologyOp[], marks: Record<string, Mark>): ZoneView[] {
  const before: Zone[] = zonesOf(g);
  // The host's own zone rules, run on a copy that holds only the nodes and zones.
  const copy = { editor: { nodes, ui_state: { zones: structuredClone(before) } } };
  for (const op of topology) {
    try {
      if (op.kind === "set_zone" || op.kind === "delete_zone") editDocument(copy, op);
    } catch {
      // The host rejects such a proposal before it reaches the card.
    }
  }
  const gone = new Set(Object.entries(marks).filter(([, m]) => m.diff === "gone").map(([id]) => id));
  const after: Zone[] = zonesOf(copy.editor)
    .map((z: Zone) => ({ ...z, node_ids: z.node_ids.filter((id) => !gone.has(id)) }))
    .filter((z: Zone) => z.node_ids.length);
  const views: ZoneView[] = after.map((z) => {
    const was = before.find((b) => b.id === z.id);
    const changed = was && (was.label !== z.label || was.color !== z.color || was.node_ids.join("\n") !== z.node_ids.join("\n"));
    return { ...z, ...(was ? (changed ? { diff: "mod" as const, was: was.label } : {}) : { diff: "add" as const }) };
  });
  for (const z of before) if (!after.some((a) => a.id === z.id)) views.push({ ...z, diff: "gone" });
  return views;
}

const escape = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sameShape = (formulas: [string, string][]) => {
  const shapes = formulas.map(([k, f]) => f.replace(new RegExp("\\b" + escape(k) + "\\b", "g"), "X_i"));
  return shapes.every((x) => x === shapes[0]) ? shapes[0] : null;
};
const weightsText = (weights: Record<string, number>) => {
  const entries = Object.entries(weights);
  const w = entries[0]?.[1];
  const factor = (v: number) => (v === 1 ? "" : numText(v) + " × ");
  if (entries.length > 1 && entries.every(([, v]) => v === w)) return factor(w) + "(" + entries.map(([k]) => k).join(" + ") + ")";
  return entries.map(([k, v]) => factor(v) + k).join(" + ");
};

/** What a shared transfer definition sets, in words: one row per kind of item, rare items folded. */
function definitionRows(def: Definition, disp: TransferDisplay, ids: string[], nodeName: (id: string) => string, fluxUnit:(k:string)=>string, old?: Definition): Row[] {
  const diff: Diff = old ? "mod" : "add";
  const named = (k: string) => disp.names?.[k];
  const changed = <T,>(a: T, b: T | undefined) => !old || JSON.stringify(a) !== JSON.stringify(b);
  const rows: Row[] = [];
  const flux = Object.entries(def.flux_g_h ?? {}).filter(([k, v]) => changed(v, old?.flux_g_h?.[k]));
  const shape = flux.length > 1 && new Set(flux.map(([k])=>fluxUnit(k))).size === 1 ? sameShape(flux) : null;
  if (shape)
    rows.push({ ids, diff, verb: "通量", what: flux.length + " 个组分，同一形式", to: prettyExpr(shape).replaceAll("X_i", "Xᵢ"),
      unit: fluxUnit(flux[0][0]), mono: true, more: { summary: "逐项公式（"+fluxUnit(flux[0][0])+"）", items: flux.map(([k, v]) => ({ name: k, value: prettyExpr(v) })) } });
  else
    for (const [k, v] of flux)
      rows.push({ ids, diff, verb: "通量", what: k, to: prettyExpr(v), unit: fluxUnit(k), mono: true,
        ...(old?.flux_g_h?.[k] ? { from: prettyExpr(old.flux_g_h[k]) } : {}) });
  const params = Object.entries(def.parameters ?? {}).filter(([k, v]) => changed(v, old?.parameters?.[k]));
  const param = ([k, v]: [string, number]): Row => ({ ids, diff, verb: "参数", what: named(k) ?? k, ...(named(k) ? { sym: k } : {}),
    to: num(v).text, full: num(v).full, unit: disp.units?.[k],
    ...(old?.parameters && k in old.parameters ? { from: numText(old.parameters[k]) } : {}) });
  const shown = params.length > 4 ? params.slice(0, 3) : params;
  rows.push(...shown.map(param));
  if (params.length > shown.length) {
    const rest = params.slice(shown.length);
    rows.push({ ids, diff, verb: "参数", what: "其余 " + rest.length + " 项", to: "",
      more: { summary: rest.map(([k]) => named(k) ?? k).join("、"),
        items: rest.map(([k, v]) => ({ name: named(k) ?? k, ...(named(k) ? { sym: k } : {}),
          value: (old?.parameters && k in old.parameters ? numText(old.parameters[k]) + " → " : "") + numText(v) + (disp.units?.[k] ? " " + disp.units[k] : "") })) } });
  }
  for (const [k, b] of Object.entries(def.bindings ?? {})) {
    if (!changed(b, old?.bindings?.[k])) continue;
    // A component read as itself at the interface's upper end says nothing a person needs.
    const keys = Object.keys(b.weights ?? {});
    if (b.at === "source" && keys.length === 1 && keys[0] === k && b.weights[k] === 1) continue;
    rows.push({ ids, diff, verb: "变量", what: named(k) ?? k, ...(named(k) ? { sym: k } : {}), sub: weightsText(b.weights ?? {}),
      to: b.at === "source" ? "界面起点" : b.at === "target" ? "界面终点" : "取自 " + nodeName(b.at) });
  }
  const defs = (def.definitions ?? []).filter((d) => changed(d.expr, old?.definitions?.find((x) => x.name === d.name)?.expr));
  if (defs.length)
    rows.push({ ids, diff, verb: "中间量", what: defs.length + " 个", sub: defs.map((d) => d.name).join("、"), to: "",
      more: { summary: "逐项表达式", items: defs.map((d) => ({ name: d.name, value: prettyExpr(d.expr) })) } });
  return rows;
}

/** The card's rows, grouped the way the canvas reads: run settings, nodes, links, each transfer group, then values per object. */
export function proposalRows(g: Graph, topology: TopologyOp[] = [], changes: FieldChange[] = [], layout?: LayoutPatch): Group[] {
  const after = overlay(g, topology, []).graph;
  const nameIn = (graph: Graph, id: string) => String(graph.nodes.find((n) => n.id === id)?.data.label || id);
  const before = (id: string) => nameIn(g, id);
  const name = (id: string) => nameIn(after, id);
  const route = (s: string, t: string, at = name) => at(s) + " → " + at(t);
  const labels = new Map<string, string>(componentFields(g).map((f: { key: string; label: string }) => [f.key, f.label]));
  for (const op of topology) if (op.kind === "set_components") for (const f of op.fields ?? []) labels.set(f.key, f.label);
  const component = (k: string) => labels.get(k) && labels.get(k) !== k ? labels.get(k)! : k;
  const settings: Row[] = [], components: Row[] = [], nodes: Row[] = [],
    links: Row[] = [],
    transfer: Row[] = [];
  const moved: string[] = [];
  const zoneRows: Row[] = [], compositeRows: Row[] = [], wordRows: Row[] = [];
  const words = wordsOf(g), kindNames: Record<string, string> = nodeKindLabels(g, words);
  const compositesBefore = compositesOf(g);
  const zonesBefore: Zone[] = zonesOf(g);
  const fluxUnit = (k:string) => componentMeasures(after,k).flux;
  const displays: Record<string, TransferDisplay> = { ...(g.metadata?.transfer_display ?? {}) };
  const transferGroups = new Map<string, { note?: string; edges: Row[]; definition: Row[] }>();
  const transferGroup = (id: string) => {
    if (!transferGroups.has(id)) transferGroups.set(id, { edges: [], definition: [] });
    return transferGroups.get(id)!;
  };
  const groupEdges = (group: string) => [
    ...g.edges.filter((x) => x.data?.kind === "transfer" && x.data.group === group).map((x) => x.id),
    ...topology.filter((x) => x.kind === "add_transfer_instance" && x.group === group).map((x) => x.id),
  ];
  const valueLabel = (group: string, k: string, v: unknown) => displays[group]?.values?.[k]?.[String(v)] ?? numText(v);
  const instance = (group: string, parameters: Record<string, number> = {}) =>
    Object.entries(parameters).map(([k, v]) => displays[group]?.values?.[k]?.[String(v)] ?? (displays[group]?.names?.[k] ?? k) + " " + numText(v)).join("、");
  for (const op of topology) {
    const e = g.edges.find((x) => x.id === op.id);
    switch (op.kind) {
      case "set_components": {
        // The applied toast may already be reading the new graph. Compare against the preview's baseline.
        const old = op.prior?.fields ?? componentFields(g) as NonNullable<TopologyOp["fields"]>;
        const next = op.fields ?? [];
        const previous = new Map(old.map(f => [f.key, f]));
        const retained = new Set(next.map(f => f.key));
        for (const f of next) {
          const before = previous.get(f.key);
          if (before && before.label === f.label && before.unit === f.unit &&
              before.basis === (f.basis ?? "") && before.basis_key === f.basis_key && classLabel(before)===classLabel(f)) continue;
          components.push({ ids: [], diff: before ? "mod" : "add", verb: before ? "登记" : "新增",
            what: f.key, from: before && [before.unit,classLabel(before)].filter(Boolean).join(" · "), to: [f.label,f.unit,f.basis,f.basis_key,op.rate_units?.[f.key],classLabel(f)].filter(Boolean).join(" · ") });
        }
        for (const f of old.filter(f => !retained.has(f.key)))
          components.push({ ids: [], diff: "gone", verb: "移除", what: f.key, from: f.unit, to: "" });
        const oldOrder = old.filter(f => retained.has(f.key)).map(f => f.key);
        const newOrder = next.filter(f => previous.has(f.key)).map(f => f.key);
        if (newOrder.some((k, i) => k !== oldOrder[i]))
          components.push({ ids: [], diff: "mod", verb: "调整", what: "组分顺序", from: oldOrder.join("、"), to: newOrder.join("、") });
        break;
      }
      case "set_quantity_kinds": {
        const old = g.metadata?.quantity_kinds ?? [], next = op.kinds ?? [];
        const describe = (k:typeof old[number]) => [k.label+"（"+k.key+"）", "基准 "+k.base_unit, "报表 "+(k.report_unit ?? k.base_unit),
          ...k.units.map(u=>"1 "+u.symbol+" = "+u.factor+" "+k.base_unit+"（"+u.source+"）")].join(" · ");
        for (const key of new Set([...old,...next].map(k=>k.key))) {
          const a=old.find(k=>k.key===key), b=next.find(k=>k.key===key);
          if (JSON.stringify(a)!==JSON.stringify(b)) components.push({ids:[],diff:!a?"add":!b?"gone":"mod",verb:"计量种类",
            what:b?.label ?? a?.label ?? key,from:a && describe(a),to:b ? describe(b) : ""});
        }
        break;
      }
      case "migrate_basis":
        for (const r of op.impact ?? []) components.push({ids:[],diff:"mod",verb:"映射",what:r.components.join("、"),from:r.from,to:r.to,
          more:{summary:"受影响的初值、边和绑定",items:[["初值节点",r.initials],["进水序列",r.inlets],["连线",r.edges],["UDM 绑定",r.bindings]]
            .map(([title,ids])=>({name:String(title),value:(ids as string[]).join("、") || "无"}))}});
        break;
      case "fill_missing_initials":
        for (const r of op.filled ?? []) for (const k of r.components) nodes.push({ids:[r.node],diff:"mod",verb:"填写",
          what:name(r.node)+" · "+component(k),from:"未填写",to:show(op.values?.[k]),unit:componentUnit(g,k)});
        break;
      case "set_initials": {
        const old = g.nodes.find(n => n.id === op.id)?.data;
        const type = after.nodes.find((n) => n.id === op.id)?.type;
        if (op.volume !== undefined) nodes.push({ ids: [op.id], diff: "mod", verb: "设定", what: name(op.id) + " 容积",
          from: show(old?.volume), to: numText(op.volume), unit: "m³" });
        const values = Object.entries(op.values ?? {}).map(([k,v]) => [k,op.converted?.[k]?.value ?? v] as const);
        const unit = (key: string) => op.converted?.[key]?.unit ?? op.units?.[key] ?? componentUnit(after, key);
        const was = (key: string) => (old?.[key] != null && old[key] !== op.values?.[key] ? numText(old[key]) + " → " : "");
        if (values.length <= 3)
          for (const [key, value] of values)
            nodes.push({ ids: [op.id], diff: "mod", verb: "赋值", what: name(op.id) + " · " + component(key), from: show(old?.[key]),
              to: show(value), unit: unit(key) });
        else
          nodes.push({ ids: [op.id], diff: "mod", verb: type === "input" ? words.inlet + "浓度" : "初值", what: name(op.id),
            sub: values.length + " 个组分", to: "",
            more: { summary: "逐项数值", items: values.map(([key, value]) => ({ name: component(key), ...(component(key) !== key ? { sym: key } : {}),
              value: was(key) + numText(value) + " " + unit(key) })) } });
        break;
      }
      case "set_run_settings":
        for (const [key, value] of Object.entries(op.settings ?? {})) {
          const next = settingValue(key, value);
          const old = g.metadata?.calculationParameters?.[key];
          const prior = old === undefined ? undefined : settingValue(key, old).text;
          settings.push({ ids: [], diff: "mod", verb: "设定", what: settingNames[key] ?? key, to: next.text, unit: next.unit,
            full: next.full, ...(prior !== undefined && prior !== next.text ? { from: prior } : {}) });
        }
        break;
      case "slice_forcing":
        nodes.push({ids:[op.id],diff:"mod",verb:words.inlet,what:name(op.id),from:op.previous,
          to:"原表 "+op.start_index+"–"+op.end_index+" · "+numText(op.series?.end_h ?? 0)+" h"});
        break;
      case "import_forcing": case "clear_forcing":
        nodes.push({ids:[op.id],diff:"mod",verb:words.inlet,what:name(op.id),from:op.previous??"常数"+words.inlet,
          to:op.series ? op.series.source.name+" · "+op.series.points+" 点 · 0–"+numText(op.series.end_h)+" h" : "常数"+words.inlet});
        break;
      case "set_volume_mode":
        if (op.volume_mode) nodes.push({ ids: [op.id], diff: "mod", verb: "设定", what: name(op.id) + " 容积模式",
          from: volumeModeLabels[op.previous === "variable" ? "variable" : "fixed"], to: volumeModeLabels[op.volume_mode] });
        break;
      case "set_flow_rule": {
        const ruleNames:Record<string,string>={fixed:"固定流量",inlet:"跟随"+words.inlet,balance:"恒容"+words.volume+"平衡"};
        links.push({ids:[op.id],diff:"mod",verb:words.volume,what:e?route(e.source,e.target):op.id,from:ruleNames[op.previous??"fixed"],
          to:(ruleNames[op.rule??""]??"")+(op.flow_rate!=null?" · "+numText(op.flow_rate):""),unit:op.flow_rate!=null?"m³/h":undefined});
        break;
      }
      case "add_node":
        nodes.push({ ids: [op.id], diff: "add", verb: "新增", what: op.label ?? op.id, sub: kindNames[op.type ?? ""] ?? op.type, to: op.volume == null ? "" : numText(op.volume), unit: "m³" });
        break;
      case "convert_node":
        nodes.push({ ids: [op.id], diff: "mod", verb: "转换", what: before(op.id), from: kindNames.tank, to: kindNames.udm });
        break;
      case "rename_node":
        nodes.push({ ids: [op.id], diff: "mod", verb: "改名", what: before(op.id), to: op.label ?? "" });
        break;
      case "move_node":
        moved.push(op.id);
        break;
      case "delete_node":
        nodes.push({ ids: [op.id], diff: "gone", verb: "删除", what: before(op.id), sub: "连同相连的线", to: "" });
        break;
      case "set_zone": {
        const was = zonesBefore.find((z) => z.id === op.id);
        const members = (op.node_ids ?? []).map(name);
        zoneRows.push({ ids: op.node_ids ?? [], diff: was ? "mod" : "add", verb: was ? "修改" : "新增",
          what: op.label ?? op.id, sub: members.length + " 个节点", ...(was && was.label !== op.label ? { from: was.label } : {}),
          to: members.join("、") });
        break;
      }
      case "set_composite": {
        const was = compositesBefore.find((c: { id: string }) => c.id === op.id);
        compositeRows.push({ ids: [], diff: was ? "mod" : "add", verb: was ? "修改" : "新增", what: op.label ?? op.id, sub: op.id,
          ...(was ? { from: compositeFormula(was) + (was.unit !== op.unit ? " · " + was.unit : "") } : {}),
          to: op.terms ? compositeFormula({ terms: op.terms }) : "", unit: op.unit });
        break;
      }
      case "delete_composite": {
        const was = compositesBefore.find((c: { id: string }) => c.id === op.id);
        compositeRows.push({ ids: [], diff: "gone", verb: "删除", what: was?.label ?? op.id, sub: op.id, to: "" });
        break;
      }
      case "set_vocabulary": {
        const copy = { editor: { ui_state: structuredClone(g.ui_state ?? {}), metadata: g.metadata } };
        try {
          editDocument(copy, op);
        } catch {
          // The host rejects such a proposal before it reaches the card.
        }
        const next = wordsOf(copy.editor), preset = presetOf(copy.editor);
        if (preset.id !== presetOf(g).id) wordRows.push({ ids: [], diff: "mod", verb: "预设", what: "整套用词", from: presetOf(g).label, to: preset.label });
        for (const k of Object.keys(vocabularyKeys) as (keyof typeof vocabularyKeys)[])
          if (next[k] !== words[k]) wordRows.push({ ids: [], diff: "mod", verb: "改为", what: vocabularyKeys[k].role, from: words[k], to: next[k] });
        break;
      }
      case "delete_zone": {
        const was = zonesBefore.find((z) => z.id === op.id);
        zoneRows.push({ ids: was?.node_ids ?? [], diff: "gone", verb: "解散", what: was?.label ?? op.id, sub: "节点保留", to: "" });
        break;
      }
      case "add_edge":
        links.push({ ids: [op.id], diff: "add", verb: "新增", what: route(op.source ?? "", op.target ?? ""), to: op.flow_rate == null ? "" : numText(op.flow_rate), unit: "m³/h" });
        break;
      case "reconnect_edge":
        links.push({
          ids: [op.id + "→", op.id],
          diff: "mod",
          verb: "改接",
          what: e ? route(e.source, e.target, before) : op.id,
          to: "改为 " + route(op.source ?? "", op.target ?? ""),
        });
        break;
      case "delete_edge":
        links.push({ ids: [op.id], diff: "gone", verb: "删除", what: e ? route(e.source, e.target, before) : op.id, to: "" });
        break;
      case "set_transfer_parameters": {
        const group = e?.data?.group ?? "";
        const names = displays[group]?.names ?? {};
        for (const [k, v] of Object.entries(op.parameters ?? {})) {
          const old = e?.data?.parameters?.[k];
          transferGroup(group).edges.push({ ids: [op.id], diff: "mod", verb: "设定", what: e ? route(e.source, e.target) : op.id,
            sub: names[k] ?? k, from: old === undefined ? undefined : valueLabel(group, k, old), to: valueLabel(group, k, v) });
        }
        break;
      }
      case "add_transfer_instance": {
        const group = op.group ?? "";
        if (op.display) displays[group] = op.display;
        const t = transferGroup(group);
        t.edges.push({ ids: [op.id], diff: "add", verb: "新增界面", what: route(op.source ?? "", op.target ?? ""), sub: instance(group, op.parameters), to: "" });
        if (op.definition) {
          t.note = "新增共享定义";
          t.definition = definitionRows(op.definition, displays[group] ?? {}, groupEdges(group), name, fluxUnit);
        }
        break;
      }
      case "set_transfer_definition": {
        const ids = groupEdges(op.id);
        const t = transferGroup(op.id);
        t.note = "修改共享定义 · 影响 " + ids.length + " 个界面";
        const old = (g.metadata?.transfer_groups as Record<string, Definition> | undefined)?.[op.id];
        if (op.definition) t.definition = definitionRows(op.definition, displays[op.id] ?? {}, ids, name, fluxUnit, old ?? undefined);
        break;
      }
      case "add_transfer":
        transfer.push({ ids: [op.id], diff: "add", verb: "新增", what: route(op.source ?? "", op.target ?? ""), sub: op.component, to: prettyExpr(op.formula ?? ""), unit: fluxUnit(op.component ?? ""), mono: true });
        break;
      case "transfer_formula":
        transfer.push({ ids: [op.id], diff: "mod", verb: "修改", what: e ? route(e.source, e.target, before) : op.id, sub: op.component, to: prettyExpr(op.formula ?? ""), unit: fluxUnit(op.component ?? ""), mono: true });
        break;
    }
  }
  for (const n of layout?.nodes ?? []) {
    if (g.nodes.some(old => old.id === n.id) && !moved.includes(n.id)) moved.push(n.id);
  }
  if (moved.length)
    nodes.push({ ids: moved, diff: "mod", verb: "布局", to: "",
      what: moved.length === 1 ? "调整 " + name(moved[0]) + " 的位置" : "调整 " + moved.length + " 个节点的位置" });
  if (reviewsPorts(topology)) {
    const ports = (layout?.edges ?? []).filter(e => g.edges.some(old => old.id === e.id)).map(e => e.id);
    if (ports.length) links.push({ ids: ports, diff: "mod", verb: "布局", to: "", what: "调整 " + ports.length + " 条连线的端口" });
  }
  const groups: Group[] = [];
  if (settings.length) groups.push({ title: "运行设置", rows: settings });
  if (components.length) groups.push({ title: "组分", rows: components });
  if (nodes.length) groups.push({ title: "节点", rows: nodes });
  if (links.length) groups.push({ title: "连线", rows: links });
  if (zoneRows.length) groups.push({ title: "分区", note: "不影响计算", rows: zoneRows });
  if (compositeRows.length) groups.push({ title: "合成量", note: "不影响计算", rows: compositeRows });
  if (wordRows.length) groups.push({ title: "界面用词", note: "不影响计算", rows: wordRows });
  for (const [id, t] of transferGroups)
    groups.push({ title: displays[id]?.label ?? "传质组 " + id, note: t.note, rows: [...t.edges, ...t.definition] });
  if (transfer.length) groups.push({ title: "传质", rows: transfer });
  const byObject = new Map<string, Group>();
  for (const c of changes) {
    const key = c.object_type + ":" + c.object_id;
    if (!byObject.has(key)) {
      const e = after.edges.find((x) => x.id === c.object_id);
      const n = after.nodes.find((x) => x.id === c.object_id);
      const title =
        c.object_type === "edge"
          ? e ? route(e.source, e.target) : c.object_id
          : name(c.object_id) + (n ? " · " + (kindNames[n.type] ?? n.type) : "");
      byObject.set(key, { title, rows: [] });
      groups.push(byObject.get(key)!);
    }
    const unit = c.unit || (c.field === "concentration" && c.component ? componentUnit(after, c.component) : "");
    const to = num(c.value);
    byObject.get(key)!.rows.push({ ids: [c.object_id], diff: "mod", verb: "修改",
      what: c.field === "concentration" && c.component ? component(c.component) : fieldName(c),
      from: show(c.old_value), to: to.text, full: to.full, unit });
  }
  return groups;
}

/** A short name for the proposal: the one object it touches, or what kind of change it is. */
export function proposalTitle(g: Graph, topology: TopologyOp[] = [], changes: FieldChange[] = []) {
  if (!changes.length && topology.length === 1 && topology[0].kind === "arrange_layout") return "整理流程图";
  const only = (...kinds: string[]) => !changes.length && topology.length > 0 && topology.every((op) => kinds.includes(op.kind));
  if (only("set_zone", "delete_zone")) return "画布分区";
  if (only("set_composite", "delete_composite")) return "合成量";
  if (only("set_vocabulary")) return "界面用词";
  if (topology.length) return "流程修改";
  const objects = new Set(changes.map((c) => c.object_type + ":" + c.object_id));
  if (objects.size === 1) {
    const c = changes[0];
    const e = g.edges.find((x) => x.id === c.object_id);
    const label = (id: string) => String(g.nodes.find((n) => n.id === id)?.data.label || id);
    return "修改 " + (c.object_type === "edge" && e ? label(e.source) + " → " + label(e.target) : label(c.object_id));
  }
  return "参数修改";
}
