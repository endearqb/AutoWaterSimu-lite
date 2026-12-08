// Process Sankey of one component: inlets on the left, outlets on the right, internal nodes (or
// zones) in columns along the flow topology, the same for every component. Flows cancel around
// each cycle; what still runs backwards rises over the columns as a recycle band, and a recycle
// cancelled completely stays as a dashed loop. Boundary exchange, reactions, storage and the
// unclosed rest enter from a gutter above and leave through a gutter below. Model and geometry
// only; FlowFigure draws them.
import type { Sankey } from "./FateTab";

export type FlowLevel = "node" | "zone";
type Role = "inlet" | "outlet" | "internal";
export type Group = { id: string; label: string; role: Role; zone?: string; members: string[]; order: number; rank: number };
export type FlowEdge = { key: string; a: string; b: string; v: number; orig: number; via: string[] };
export type TermKind = "boundary" | "gen" | "con" | "store" | "res";
export type Term = { id: string; label: string; cat: "bnd" | "rx" | "st" | "res"; kind: TermKind; items: Map<string, number> };
export type FlowModel = {
  level: FlowLevel;
  groups: Map<string, Group>;
  edges: FlowEdge[];
  src: Term[];
  snk: Term[];
  /** Forward flows after cancellation: ribbons from a column to a later one. */
  live: FlowEdge[];
  /** Backward links: a band while net flow remains, a dashed loop once cancelled. */
  loops: FlowEdge[];
  total: number;
  split: boolean;
};

/** Reaction terms below this share of all sources fold together; residuals below it hide. */
const minor = 0.005;
/** A cancelled recycle at least this share of all sources is drawn as a loop. */
const loopShare = 0.05;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const termSum = (t: Term) => sum([...t.items.values()]);

/** Removes every directed cycle by its smallest flow; net transport between nodes is unchanged. */
export function cancelCycles(E: { a: string; b: string; v: number }[]) {
  for (let it = 0; it < 500; it++) {
    const adj = new Map<string, typeof E>();
    for (const e of E) if (e.v > 0) (adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push(e);
    const state = new Map<string, 1 | 2>(),
      stack: typeof E = [];
    const dfs = (u: string): typeof E | null => {
      state.set(u, 1);
      for (const e of adj.get(u) ?? []) {
        if (state.get(e.b) === 1) return [...stack.slice(stack.findIndex((x) => x.a === e.b)), e];
        if (!state.get(e.b)) {
          stack.push(e);
          const r = dfs(e.b);
          if (r) return r;
          stack.pop();
        }
      }
      state.set(u, 2);
      return null;
    };
    let cycle: typeof E | null = null;
    for (const u of adj.keys()) if (!state.get(u) && (cycle = dfs(u))) break;
    if (!cycle) return;
    const m = Math.min(...cycle.map((e) => e.v));
    for (const e of cycle) e.v = e.v - m <= m * 1e-12 ? 0 : e.v - m;
  }
}

export function flowModel(data: Sankey, level: FlowLevel): FlowModel {
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const zones = new Map((data.zones ?? []).map((z) => [z.id, z]));
  const gid = (id: string) => {
    const n = byId.get(id);
    return level === "zone" && n?.role === "internal" && n.zone && zones.has(n.zone) ? "z:" + n.zone : id;
  };
  const label = (id: string) => byId.get(id)?.label ?? id;
  const groups = new Map<string, Group>();
  for (const n of data.nodes) {
    const g = gid(n.id);
    if (!groups.has(g))
      groups.set(g, { id: g, label: g.startsWith("z:") ? zones.get(n.zone!)!.label : n.label, role: n.role, zone: n.zone, members: [], order: groups.size, rank: 1 });
    groups.get(g)!.members.push(n.id);
  }
  const src = new Map<string, Term>(),
    snk = new Map<string, Term>();
  const term = (M: Map<string, Term>, id: string, name: string, cat: Term["cat"], kind: TermKind) => {
    if (!M.has(id)) M.set(id, { id, label: name, cat, kind, items: new Map() });
    return M.get(id)!;
  };
  const add = (T: Term, g: string, v: number) => T.items.set(g, (T.items.get(g) ?? 0) + v);

  // Columns follow the links of the frozen graph, whatever this component carries along them.
  const next = new Map<string, string[]>();
  for (const f of data.flows) {
    const a = gid(f.from),
      b = gid(f.to);
    if (a === b || byId.get(f.from)?.role !== "internal" && f.kind === "boundary" || byId.get(f.to)?.role !== "internal" && f.kind === "boundary") continue;
    if (!next.get(a)?.includes(b)) (next.get(a) ?? next.set(a, []).get(a)!).push(b);
  }
  const state = new Map<string, 1 | 2>(),
    back = new Set<string>();
  const visit = (u: string) => {
    state.set(u, 1);
    for (const w of next.get(u) ?? []) {
      if (state.get(w) === 1) back.add(u + ">" + w);
      else if (!state.get(w)) visit(w);
    }
    state.set(u, 2);
  };
  const all = [...groups.values()];
  for (const g of [...all.filter((g) => g.role === "inlet"), ...all]) if (!state.get(g.id)) visit(g.id);
  for (const g of all) g.rank = g.role === "inlet" ? 0 : 1;
  for (let i = 0; i < all.length; i++)
    for (const [a, list] of next)
      for (const b of list) {
        const gb = groups.get(b)!;
        if (!back.has(a + ">" + b) && gb.role === "internal") gb.rank = Math.max(gb.rank, groups.get(a)!.rank + 1);
      }

  const ax = new Map<string, FlowEdge>();
  for (const f of data.flows) {
    if (!(f.value !== 0 && Number.isFinite(f.value))) continue;
    const [from, to, v] = f.value < 0 ? [f.to, f.from, -f.value] : [f.from, f.to, f.value];
    const rf = byId.get(from)?.role,
      rt = byId.get(to)?.role;
    if (f.kind === "boundary" && (rf !== "internal" || rt !== "internal")) {
      // A reservoir is a side of the plant, not a column: it enters above or leaves below.
      if (rf !== "internal") add(term(src, "b:" + from, label(from), "bnd", "boundary"), gid(to), v);
      else add(term(snk, "b:" + to, label(to), "bnd", "boundary"), gid(from), v);
      continue;
    }
    const a = gid(from),
      b = gid(to);
    if (a === b) continue;
    const key = a + ">" + b;
    const e = ax.get(key) ?? { key, a, b, v: 0, orig: 0, via: [] };
    e.v += v;
    e.via.push(f.id);
    ax.set(key, e);
  }
  const edges = [...ax.values()];
  for (const e of edges) e.orig = e.v;
  const internal = (g: string) => groups.get(g)?.role === "internal";
  cancelCycles(edges.filter((e) => internal(e.a) && internal(e.b)));

  let split = true;
  // Process terms at rounding level of the largest flow are arithmetic noise, e.g. a conserved quantity.
  const noise = 1e-9 * Math.max(0, ...data.flows.map((f) => Math.abs(f.value)), ...data.nodes.flatMap((n) => n.reaction?.processes.map((p) => Math.abs(p.value)) ?? []));
  for (const n of data.nodes) {
    if (n.role !== "internal") continue;
    const g = gid(n.id),
      r = n.reaction;
    // Each member adds its own sign, so production in one pool never hides consumption in another.
    if (r?.source === "recomputed") {
      for (const p of r.processes)
        if (p.value > noise) add(term(src, "p+:" + p.name, p.name, "rx", "gen"), g, p.value);
        else if (p.value < -noise) add(term(snk, "p-:" + p.name, p.name, "rx", "con"), g, -p.value);
    } else if (r && r.source !== "none" && r.total !== null && r.total !== 0) {
      split = false;
      const name = r.source === "fixed" ? "定值维持" : "反应（收支差）";
      if (r.total > 0) add(term(src, "r+:" + name, name, "rx", "gen"), g, r.total);
      else add(term(snk, "r-:" + name, name, "rx", "con"), g, -r.total);
    }
    if (n.storage != null && n.storage !== 0) {
      if (n.storage > 0) add(term(snk, "st+", "库存增加", "st", "store"), g, n.storage);
      else add(term(src, "st-", "库存减少", "st", "store"), g, -n.storage);
    }
  }
  // Inventory change far below the flows is solver noise at a steady state; the residual check
  // below still catches a real imbalance.
  for (const [M, id] of [[src, "st-"], [snk, "st+"]] as const) {
    const T = M.get(id);
    if (T && termSum(T) < minor * (sum(edges.filter((e) => groups.get(e.a)?.role === "inlet").map((e) => e.v)) + sum([...src.values()].filter((x) => x.kind !== "store").map(termSum))))
      M.delete(id);
  }
  const sources = () => sum(edges.filter((e) => groups.get(e.a)?.role === "inlet").map((e) => e.v)) + sum([...src.values()].map(termSum));
  let total = sources();
  for (const [M, kind, id] of [[src, "gen", "p+:其他过程"], [snk, "con", "p-:其他过程"]] as const) {
    const small = [...M.values()].filter((T) => T.kind === kind && termSum(T) < minor * total);
    if (small.length < 2) continue;
    const other = term(M, id, "其他过程", "rx", kind);
    for (const T of small) {
      M.delete(T.id);
      for (const [g, v] of T.items) add(other, g, v);
    }
  }
  for (const g of groups.values()) {
    if (g.role !== "internal") continue;
    let b = 0;
    for (const e of edges) b += (e.b === g.id ? e.v : 0) - (e.a === g.id ? e.v : 0);
    for (const T of src.values()) b += T.items.get(g.id) ?? 0;
    for (const T of snk.values()) b -= T.items.get(g.id) ?? 0;
    // Positive: more arrives than the ledger sends on.
    if (Math.abs(b) > minor * total) add(b > 0 ? term(snk, "res+", "未闭合", "res", "res") : term(src, "res-", "未闭合", "res", "res"), g.id, Math.abs(b));
  }
  total = sources();
  const active = new Set([...edges.filter((e) => e.v > 0).flatMap((e) => [e.a, e.b]), ...[...src.values(), ...snk.values()].flatMap((T) => [...T.items.keys()])]);
  for (const g of [...groups.keys()]) if (!active.has(g)) groups.delete(g);
  // Close the gaps that inactive groups leave between columns.
  const ranks = [...new Set([...groups.values()].filter((g) => g.role === "internal").map((g) => g.rank))].sort((x, y) => x - y);
  for (const g of groups.values()) if (g.role === "internal") g.rank = ranks.indexOf(g.rank) + 1;
  const col = (g: Group) => (g.role === "inlet" ? 0 : g.role === "outlet" ? Infinity : g.rank);
  const backward = (e: FlowEdge) => col(groups.get(e.b)!) <= col(groups.get(e.a)!);
  const kept = edges.filter((e) => groups.has(e.a) && groups.has(e.b));
  const live = kept.filter((e) => e.v > 0 && !backward(e));
  const loops = kept.filter((e) => backward(e) && (e.v > 0 || e.orig >= loopShare * total));
  const order: Record<TermKind, number> = { boundary: 0, gen: 1, con: 1, store: 2, res: 3 };
  const sorted = (M: Map<string, Term>) => [...M.values()].sort((a, b) => order[a.kind] - order[b.kind] || termSum(b) - termSum(a));
  return { level, groups, edges, live, src: sorted(src), snk: sorted(snk), loops, total, split };
}

/* ---------------- geometry ---------------- */

export const NW = 10;
export const est = (s: string) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 256 ? 6.4 : 11.5), 0);
export const ribbon = (x0: number, y0: number, x1: number, y1: number, w: number) => {
  const m = (x0 + x1) / 2;
  return `M${x0},${y0}C${m},${y0} ${m},${y1} ${x1},${y1}L${x1},${y1 + w}C${m},${y1 + w} ${m},${y0 + w} ${x0},${y0 + w}Z`;
};
/** A gutter lane: along y=ya from xr to the bend at xl, down to yt, then along to xN. */
function gutter(xr: number, ya: number, w: number, xl: number, yt: number, xN: number, rot: boolean) {
  const ri = 4,
    ro = ri + w,
    yb = ya + w,
    P = (x: number, y: number) => (rot ? -x + "," + -y : x + "," + y);
  return `M${P(xr, ya)}L${P(xl - ri, ya)}A${ro},${ro} 0 0 1 ${P(xl + w, yb + ri)}L${P(xl + w, yt - ri)}A${ri},${ri} 0 0 0 ${P(xl + w + ri, yt)}L${P(xN, yt)}L${P(xN, yt + w)}L${P(xl + w + ri, yt + w)}A${ro},${ro} 0 0 1 ${P(xl, yt - ri)}L${P(xl, yb + ri)}A${ri},${ri} 0 0 0 ${P(xl - ri, yb)}L${P(xr, yb)}Z`;
}

export type Placed = Group & { col: number; y: number; h: number };
export type Band = { key: string; cat: string; d: string; v: number; tip?: [number, number] };
export type Layout = {
  W: number;
  H: number;
  X: (c: number) => number;
  nc: number;
  gap: number;
  y0: number;
  groups: Placed[];
  ribbons: Band[];
  lanes: Band[];
  bars: { key: string; cat: string; x: number; y: number; h: number; label: string; v: number; side: "left" | "right" | "top" }[];
  /** Recycles: a stroked band of width w along d, or a dashed line when w is 0. */
  loops: { key: string; d: string; w: number; x: number; y: number; e: FlowEdge }[];
  zones: { id: string; x: number; y: number; w: number; h: number }[];
  /** Pixels per unit of flow, so that a comparison can be drawn at the same scale. */
  k: number;
};

/** `fixed` sets the scale, e.g. the smallest of several runs' own scales, so their widths compare. */
export function flowLayout(M: FlowModel, width: number, large: boolean, valueText: (v: number) => string, fixed?: number): Layout {
  const groups = [...M.groups.values()] as Placed[];
  const R = Math.max(1, ...groups.filter((g) => g.role === "internal").map((g) => g.rank)),
    nc = R + 2;
  for (const g of groups) g.col = g.role === "inlet" ? 0 : g.role === "outlet" ? nc - 1 : g.rank;
  const side = (list: { label: string; v: number }[], lo: number) =>
    Math.min(large ? 240 : 120, Math.max(lo, ...list.map((x) => est(x.label) + est(valueText(x.v)) + 24)));
  const back = M.loops.filter((e) => e.v > 0);
  const moving = [...M.live, ...back];
  const inSum = (g: Group) => sum(moving.filter((e) => e.b === g.id).map((e) => e.v)) + sum(M.src.map((T) => T.items.get(g.id) ?? 0));
  const outSum = (g: Group) => sum(moving.filter((e) => e.a === g.id).map((e) => e.v)) + sum(M.snk.map((T) => T.items.get(g.id) ?? 0));
  const L = side([...groups.filter((g) => g.col === 0).map((g) => ({ label: g.label, v: outSum(g) })), ...M.src.map((T) => ({ label: T.label, v: termSum(T) }))], 56);
  const Rm = side([...groups.filter((g) => g.col === nc - 1).map((g) => ({ label: g.label, v: inSum(g) })), ...M.snk.map((T) => ({ label: T.label, v: termSum(T) }))], 60);
  // A narrow card scrolls sideways rather than squeezing columns below a readable step.
  const step = large ? 96 : 60;
  const W = Math.max(width, Math.ceil(L + Rm + NW + (nc - 1) * step));
  const X = (c: number) => L + (c * (W - L - Rm - NW)) / (nc - 1);
  const gap = X(1) - X(0) - NW;

  // Scale: the busiest column gets a fixed height, then each gutter must fit beside its column.
  const cols: Record<number, number> = {};
  for (const g of groups) cols[g.col] = (cols[g.col] ?? 0) + Math.max(g.role === "inlet" ? outSum(g) : inSum(g), outSum(g));
  const base = large ? 320 : 200;
  let k = base / Math.max(...Object.values(cols), 1e-300);
  for (const list of [M.src, M.snk]) {
    const per: Record<number, { v: number; n: number }> = {};
    for (const g of groups) {
      if (g.role !== "internal") continue;
      const ws = list.map((T) => T.items.get(g.id) ?? 0).filter((v) => v > 0);
      if (!ws.length) continue;
      const c = (per[g.col] ??= { v: 0, n: 0 });
      c.v += sum(ws);
      c.n += ws.length + 1;
    }
    for (const c of Object.values(per)) {
      const room = gap * 0.44 - 12 - 4 * c.n;
      if (room > 0) k = Math.min(k, room / c.v);
    }
  }
  k = fixed ?? Math.max(k, (base * 0.12) / Math.max(...Object.values(cols), 1e-300));
  const w = (v: number) => v * k;
  for (const g of groups) g.h = Math.max(1.5, w(Math.max(g.role === "inlet" ? outSum(g) : inSum(g), outSum(g))));

  const T0 = 8;
  const block = (list: Term[]) => sum(list.map((T) => w(termSum(T)))) + 8 * Math.max(0, list.length - 1);
  const srcBand = block(M.src);
  const zonePad = M.level === "node" && groups.some((g) => g.zone && g.role === "internal") ? 14 : 0;
  // Each recycle takes its own lane above the columns: its band width and a line for its label.
  const lane = (e: FlowEdge) => (e.v > 0 ? w(e.v) : 0) + 22;
  const y0 = T0 + (srcBand ? srcBand + 24 : 0) + sum(M.loops.map(lane)) + 22 + zonePad;
  const byCol: Placed[][] = Array.from({ length: nc }, () => []);
  for (const g of groups) byCol[g.col].push(g);
  const pos = new Map<string, number>();
  const centre = new Map<string, number>();
  byCol.forEach((col, c) => {
    if (c > 0)
      for (const g of col) {
        const p = M.live.filter((e) => e.b === g.id && pos.has(e.a));
        centre.set(g.id, p.length ? sum(p.map((e) => pos.get(e.a)! * e.v)) / sum(p.map((e) => e.v)) : g.order);
      }
    col.sort((a, b) => (c > 0 ? centre.get(a.id)! - centre.get(b.id)! : 0) || a.order - b.order);
    let y = y0;
    col.forEach((g, i) => {
      pos.set(g.id, i);
      g.y = y;
      y += g.h + 30;
    });
  });
  const G = new Map(groups.map((g) => [g.id, g]));
  const yB = Math.max(...groups.map((g) => g.y + g.h)) + 28;
  const lanes: Band[] = [],
    ribbons: Band[] = [],
    bars: Layout["bars"] = [];
  const laneOrder = (a: [string, number], b: [string, number]) => G.get(b[0])!.col - G.get(a[0])!.col || G.get(a[0])!.y - G.get(b[0])!.y;
  const laneY = new Map<string, number>();
  // Sources: stacked bars at the top left; each item runs right, then down into its group.
  let ys = T0;
  for (const T of M.src) {
    const top = ys;
    for (const [g, v] of [...T.items].sort(laneOrder)) {
      laneY.set(T.id + "|" + g, ys);
      ys += w(v);
    }
    bars.push({ key: "t:" + T.id, cat: T.cat, x: X(0), y: top, h: Math.max(1, ys - top), label: T.label, v: termSum(T), side: "left" });
    ys += 8;
  }
  const portL = new Map<string, number>(),
    portR = new Map<string, number>();
  const shift: Record<number, number> = {};
  for (const g of [...groups].sort((a, b) => a.col - b.col || a.y - b.y)) {
    let off = 0,
      dx = shift[g.col] ?? 0;
    for (const T of M.src) {
      const v = T.items.get(g.id);
      if (!v) continue;
      const lw = w(v),
        xL = X(g.col),
        bend = xL - 7 - dx;
      dx += lw + 4;
      lanes.push({ key: "s:" + T.id + "|" + g.id, cat: T.cat, v, d: gutter(-xL, -(g.y + off + lw), lw, -bend, -(laneY.get(T.id + "|" + g.id)! + lw), -(X(0) + NW), true) });
      off += lw;
    }
    portL.set(g.id, off);
    if (off) shift[g.col] = dx + 4;
  }
  for (const g of groups) {
    let off = 0;
    for (const e of [...back.filter((e) => e.a === g.id), ...M.live.filter((e) => e.a === g.id).sort((a, b) => G.get(a.b)!.y - G.get(b.b)!.y)]) {
      (e as FlowEdge & { y0: number }).y0 = g.y + off;
      off += w(e.v);
    }
    portR.set(g.id, off);
  }
  for (const g of groups) {
    let off = portL.get(g.id) ?? 0;
    for (const e of [...back.filter((e) => e.b === g.id), ...M.live.filter((e) => e.b === g.id).sort((a, b) => G.get(a.a)!.y - G.get(b.a)!.y)]) {
      (e as FlowEdge & { y1: number }).y1 = g.y + off;
      off += w(e.v);
    }
  }
  for (const e of M.live as (FlowEdge & { y0: number; y1: number })[]) {
    const a = G.get(e.a)!,
      b = G.get(e.b)!,
      lw = w(e.v);
    ribbons.push({
      key: "ax:" + e.key,
      cat: b.role === "outlet" ? "out" : a.role === "inlet" ? "in" : "mix",
      v: e.v,
      d: ribbon(X(a.col) + NW, e.y0, X(b.col), e.y1, lw),
      ...(b.col - a.col === 1 && lw >= 16 && gap >= 48 && { tip: [(X(a.col) + NW + X(b.col)) / 2, e.y0 + lw / 2 + 4] as [number, number] }),
    });
  }
  // Sinks: each item leaves its group on the right, runs down, then right to a bar at the bottom.
  let yb = yB;
  for (const T of M.snk) {
    const top = yb;
    for (const [g, v] of [...T.items].sort(laneOrder)) {
      laneY.set("-" + T.id + "|" + g, yb);
      yb += w(v);
    }
    bars.push({ key: "t:" + T.id, cat: T.cat, x: X(nc - 1), y: top, h: Math.max(1, yb - top), label: T.label, v: termSum(T), side: "right" });
    yb += 8;
  }
  const sinkShift: Record<number, number> = {};
  for (const g of [...groups].sort((a, b) => a.col - b.col || b.y - a.y)) {
    const its = M.snk.map((T) => [T, T.items.get(g.id) ?? 0] as const).filter(([, v]) => v > 0);
    if (!its.length) continue;
    let off = portR.get(g.id) ?? 0;
    const ws = its.map(([, v]) => w(v)),
      b0 = sinkShift[g.col] ?? 0;
    its.forEach(([T, v], j) => {
      const xr = X(g.col) + NW,
        xl = xr + 7 + b0 + sum(ws.slice(j + 1).map((x) => x + 4));
      lanes.push({ key: "s:" + T.id + "|" + g.id, cat: T.cat, v, d: gutter(xr, g.y + off, ws[j], xl, laneY.get("-" + T.id + "|" + g.id)!, X(nc - 1), false) });
      off += ws[j];
    });
    sinkShift[g.col] = b0 + sum(ws.map((x) => x + 4)) + 4;
  }
  for (const g of groups)
    if (g.role !== "internal") bars.push({ key: "g:" + g.id, cat: g.role === "inlet" ? "in" : "out", x: X(g.col), y: g.y, h: g.h, label: g.label, v: g.role === "inlet" ? outSum(g) : inSum(g), side: g.col === 0 ? "left" : "right" });
    else bars.push({ key: "g:" + g.id, cat: "node", x: X(g.col), y: g.y, h: g.h, label: g.label, v: Math.max(inSum(g), outSum(g)), side: "top" });
  // Short recycles take the lowest lanes so that longer ones arch over them.
  const loopList = [...M.loops].sort((a, b) => Math.abs(G.get(a.a)!.col - G.get(a.b)!.col) - Math.abs(G.get(b.a)!.col - G.get(b.b)!.col));
  let ceiling = y0 - 12 - zonePad;
  const rise = new Map<string, number>(),
    drop = new Map<string, number>();
  const loops = loopList.map((e, i) => {
    const a = G.get(e.a)!,
      b = G.get(e.b)!,
      lw = e.v > 0 ? w(e.v) : 0,
      yl = ceiling - lw / 2 - 4;
    ceiling -= lane(e);
    if (!lw) {
      // Dashed loops land on the left of the bar, clear of the node name to its right.
      const xa = X(a.col) + 3 + (i % 2 ? -2 : 0),
        xb = X(b.col) + 3 + (i % 2 ? -2 : 0),
        s = xb < xa ? -6 : 6;
      return { key: "lp:" + e.key, e, w: 0, x: (xa + xb) / 2, y: yl - 5, d: `M${xa},${a.y - 2}V${yl + 6}Q${xa},${yl} ${xa + s},${yl}H${xb - s}Q${xb},${yl} ${xb},${yl + 6}V${b.y - 4}` };
    }
    const f = e as FlowEdge & { y0: number; y1: number };
    // The band leaves the right of its source, rises to its lane and comes down left of its target.
    const offA = rise.get(a.id) ?? 0,
      offB = drop.get(b.id) ?? 0;
    rise.set(a.id, offA + lw + 3);
    drop.set(b.id, offB + lw + 3);
    const xa = X(a.col) + NW,
      xr = xa + 6 + offA + lw / 2,
      xb = X(b.col),
      xd = xb - 6 - offB - lw / 2;
    return { key: "lp:" + e.key, e, w: lw, x: (xr + xd) / 2, y: yl - lw / 2 - 5,
      d: `M${xa},${f.y0 + lw / 2}H${xr}V${yl}H${xd}V${f.y1 + lw / 2}H${xb}` };
  });
  const zones: Layout["zones"] = [];
  if (M.level === "node") {
    const byZone = new Map<string, Placed[]>();
    for (const g of groups) if (g.role === "internal" && g.zone) (byZone.get(g.zone) ?? byZone.set(g.zone, []).get(g.zone)!).push(g);
    for (const [id, list] of byZone) {
      const x0 = X(Math.min(...list.map((g) => g.col))) - Math.min(14, gap * 0.25),
        x1 = X(Math.max(...list.map((g) => g.col))) + NW + Math.min(14, gap * 0.25) + 60,
        top = Math.min(...list.map((g) => g.y)) - 24,
        bottom = Math.max(...list.map((g) => g.y + g.h)) + 26;
      zones.push({ id, x: x0, y: top, w: Math.min(x1, X(nc - 1) - 6) - x0, h: bottom - top });
    }
  }
  const H = Math.ceil(Math.max(yb - 8 + (M.snk.length ? 12 : 0) + 28, Math.max(...groups.map((g) => g.y + g.h)) + 40));
  return { W, H, X, nc, gap, y0, groups, ribbons, lanes, bars, loops, zones, k };
}
