// Where one component comes from and where it goes, as a three-column Sankey: sources on the
// left, the plant or one node in the middle, destinations on the right. Every quantity comes from
// run-sankey; the roles in the frozen graph, not the process type, decide the layout.
import { useId, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Button, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { useQueries, useQuery, type Request } from "./resultData";
import { fmt, hours, useWidth } from "./resultFormat";
import { FlowFigure } from "./FlowFigure";
import { flowModel, type FlowLevel, type FlowModel } from "./flowSankey";
import { fateRows, flowRows, mergeRows, type Comparand } from "./sankeyCompare";
import { fate, type Cat, type Item } from "../shared/sankey-fate.js";
import { SankeyTable, sankeyText } from "./SankeyTable";
import { CopyButton } from "./CopyText";
import { composeFigure, exportFigure, fileName, legendOf } from "./sankeyExport";
import type { Composite } from "./CompositeEditor";
import css from "./FateTab.module.css";
import { useWords } from "./vocabulary";

type Process = { index: number; name: string; value: number };
type SankeyNode = {
  id: string;
  label: string;
  role: "inlet" | "outlet" | "internal";
  zone?: string;
  storage?: number | null;
  reaction?: { source: "recomputed" | "balance" | "fixed" | "none"; total: number | null; processes: Process[] };
  residual?: number | null;
};
export type Sankey = {
  mode: "point" | "window";
  index: number;
  time_h: number;
  from_time_h?: number;
  component: string;
  amount_unit: string;
  unit: string;
  reaction_source: "recomputed" | "balance" | "none";
  reaction_note?: string;
  zones?: { id: string; label: string; color: string }[];
  residual: number | null;
  quantity?: { id: string; label: string; unit: string; terms: string[] };
  nodes: SankeyNode[];
  flows: { id: string; from: string; to: string; kind: "hydraulic" | "transfer" | "boundary"; group?: string; value: number }[];
};

/** g and mol shown in the largest prefix that keeps values readable. */
function scaleOf(unit: string, max: number) {
  const steps: Record<string, [number, string][]> = {
    g: [[1e6, "t"], [1e3, "kg"]],
    mol: [[1e3, "kmol"]],
  };
  const hit = steps[unit]?.find(([d]) => max >= d);
  return hit ? { div: hit[0], unit: hit[1] } : { div: 1, unit };
}
const est = (s: string) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) < 256 ? 6.4 : 11.5), 0);
function clip(s: string, px: number) {
  if (est(s) <= px) return s;
  let out = "";
  for (const ch of s) {
    if (est(out + ch + "…") > px) break;
    out += ch;
  }
  return out + "…";
}
const ribbon = (x0: number, y0: number, x1: number, y1: number, w: number) => {
  const m = (x0 + x1) / 2;
  return `M${x0},${y0}C${m},${y0} ${m},${y1} ${x1},${y1}L${x1},${y1 + w}C${m},${y1 + w} ${m},${y0 + w} ${x0},${y0 + w}Z`;
};
/** Label baselines pushed apart so that two-line labels never overlap. */
function relax(ys: number[], step: number, lo: number) {
  let prev = lo - step;
  return ys.map((y) => (prev = Math.max(y, prev + step)));
}

type Fate = ReturnType<typeof fate>;
type Slot = Item & { b?: number };
const LINE = 30,
  TOP = 22,
  NW = 8,
  GAP = 6;
/** A's terms with B's value beside each; terms only B has follow, at zero in A. */
function overlay(a: Item[], b?: Item[]): Slot[] {
  if (!b) return a;
  const order: Cat[] = ["in", "out", "near", "bnd", "rx", "st", "res"];
  const by = new Map(b.map((t) => [t.key, t.value]));
  const rows: Slot[] = [...a.map((t) => ({ ...t, b: by.get(t.key) ?? 0 })), ...b.filter((t) => !a.some((x) => x.key === t.key)).map((t) => ({ ...t, value: 0, b: t.value }))];
  return rows.sort((x, y) => order.indexOf(x.cat) - order.indexOf(y.cat));
}
/** Height and natural scale of a figure; each slot holds the larger of A and B. */
function frameOf(sources: Slot[], sinks: Slot[], large: boolean) {
  const rows = Math.max(sources.length, sinks.length, 1);
  const H = Math.max(large ? 300 : 180, rows * LINE + TOP + 8);
  const fit = (list: Slot[]) => (H - TOP - 8 - GAP * Math.max(0, list.length - 1)) / (list.reduce((s, t) => s + Math.max(t.value, t.b ?? 0), 0) || 1);
  return { H, k: Math.min(fit(sources), fit(sinks)) };
}

const noPeers: Fate[] = [];
function Figure({ data, view, centre, ghost, peers = noPeers }: { data: Fate; view: { div: number; unit: string }; centre: string; ghost?: { letter: string; data: Fate }; peers?: Fate[] }) {
  const box = useRef<HTMLDivElement>(null);
  const W = useWidth(box, 340);
  const [active, setActive] = useState<string | null>(null);
  const { total } = data;
  const sources = overlay(data.sources, ghost?.data.sources),
    sinks = overlay(data.sinks, ghost?.data.sinks);
  const large = W > 600;
  const { H } = frameOf(sources, sinks, large);
  // Side-by-side panels share the smallest scale, so equal widths mean equal amounts.
  const k = Math.min(frameOf(sources, sinks, large).k, ...peers.map((p) => frameOf(p.sources, p.sinks, large).k));
  const side = Math.min(large ? 220 : 118, Math.max(64, (W - 3 * NW) * 0.3));
  const xs = [side, (W - NW) / 2, W - side - NW];
  const h = (v: number) => (v > 0 ? Math.max(1.5, v * k) : 0);
  const place = (list: Slot[]) => {
    const tot = list.reduce((s, t) => s + Math.max(h(t.value), h(t.b ?? 0)), 0) + GAP * Math.max(0, list.length - 1);
    let y = TOP + (H - TOP - 8 - tot) / 2;
    return list.map((t) => {
      const at = { ...t, y, h: h(t.value) };
      y += Math.max(at.h, h(t.b ?? 0)) + GAP;
      return at;
    });
  };
  const left = place(sources),
    right = place(sinks);
  const mid = Math.max(...[left, right].map((l) => l.reduce((s, t) => s + t.h, 0)), 1.5);
  const my = TOP + (H - TOP - 8 - mid) / 2;
  let inY = my,
    outY = my;
  const bands = [
    ...left.map((t) => {
      const d = ribbon(xs[0] + NW, t.y, xs[1], inY, t.h);
      inY += t.h;
      return { ...t, d };
    }),
    ...right.map((t) => {
      const d = ribbon(xs[1] + NW, outY, xs[2], t.y, t.h);
      outY += t.h;
      return { ...t, d };
    }),
  ].filter((b) => b.h > 0);
  const value = (v: number) => fmt(v / view.div, 4);
  const share = (v: number) => (total > 0 ? fmt((100 * v) / total, 3) + "%" : "—");
  const versus = (t: Slot) => (ghost ? "，" + ghost.letter + " " + value(t.b ?? 0) : "");
  const ly = relax(left.map((t) => t.y + t.h / 2 - 3), LINE, TOP);
  const ry = relax(right.map((t) => t.y + t.h / 2 - 3), LINE, TOP);
  const height = Math.ceil(Math.max(H, ...ly, ...ry) + 18);
  const label = (t: Slot & { y: number }, x: number, y: number, anchor: "start" | "end") => (
    <text key={"l" + t.key} x={x} y={y} textAnchor={anchor} className={clsx(css.label, active === t.key && css.on)}>
      <title>{t.name}</title>
      <tspan className={css.name}>{clip(t.name, side - 10)}</tspan>
      <tspan x={x} dy={13} className={css.value}>
        {value(t.value)}
      </tspan>
      {ghost && <tspan className={css.ghostValue}> → {value(t.b ?? 0)}</tspan>}
    </text>
  );
  const focus = [...left, ...right].find((b) => b.key === active);
  const totalB = ghost?.data.total;
  return (
    <figure className={css.figure} ref={box}>
      <svg width={W} height={height} role="group" aria-label={centre + " 去向，单位 " + view.unit} onMouseLeave={() => setActive(null)}>
        {bands.map((b) => (
          <path
            key={b.key + b.d}
            d={b.d}
            className={clsx(css.band, css[b.cat], active && active !== b.key && css.dim)}
            tabIndex={0}
            aria-label={b.name + " " + value(b.value) + " " + view.unit + "，占来源 " + share(b.value) + versus(b)}
            onMouseEnter={() => setActive(b.key)}
            onFocus={() => setActive(b.key)}
            onBlur={() => setActive(null)}
          />
        ))}
        {[...left.map((t) => ({ ...t, x: xs[0] })), ...right.map((t) => ({ ...t, x: xs[2] }))].map((t) => (
          <g key={"n" + t.key} onMouseEnter={() => setActive(t.key)}>
            {t.h > 0 && <rect x={t.x} y={t.y} width={NW} height={t.h} className={clsx(css.bar, css[t.cat])} aria-hidden="true" />}
            {ghost && (t.b ?? 0) > 0 && <rect x={t.x - 1} y={t.y} width={NW + 2} height={h(t.b!)} className={css.ghost} aria-hidden="true" />}
          </g>
        ))}
        <rect x={xs[1]} y={my} width={NW} height={mid} className={css.centre} aria-hidden="true" />
        {totalB !== undefined && totalB > 0 && <rect x={xs[1] - 1} y={my} width={NW + 2} height={Math.max(1.5, totalB * k)} className={css.ghost} aria-hidden="true" />}
        <text x={xs[1] + NW / 2} y={my - 8} textAnchor="middle" className={css.centreLabel}>
          {clip(centre, W / 3)}
        </text>
        {left.map((t, i) => label(t, xs[0] - 6, ly[i], "end"))}
        {right.map((t, i) => label(t, xs[2] + NW + 6, ry[i], "start"))}
      </svg>
      <figcaption className={css.readout} aria-live="polite">
        {focus ? (
          <>
            <b>{focus.name}</b> {value(focus.value)}
            {ghost && <> → {ghost.letter} {value(focus.b ?? 0)}</>} {view.unit} · {share(focus.value)}
          </>
        ) : (
          <>
            来源合计 <b>{value(total)}</b>
            {ghost && <> → {ghost.letter} {value(totalB ?? 0)}</>} {view.unit}
          </>
        )}
      </figcaption>
    </figure>
  );
}

const legend: [Cat, string][] = [
  ["in", "输入"],
  ["out", "排出"],
  ["near", "相邻节点"],
  ["bnd", "边界交换"],
  ["rx", "反应"],
  ["st", "库存"],
  ["res", "未闭合"],
];

type ZoneDef = { id: string; label: string; color?: string; node_ids: string[] };
type Run = { letter: string; run_id: string; v: Sankey; fate: Fate | null; flow: FlowModel | null };
type Props = {
  request: Request;
  runA: string;
  index: number;
  time_h: number;
  /** The time bar's window; cumulative amounts start at its start. */
  win?: [number, number] | null;
  component: string;
  node: { id: string; label: string };
  zones?: ZoneDef[];
  composites?: Composite[];
  /** Runs B–F at the saved points aligned with A's. */
  compare?: Comparand[];
};
const noCompare: Comparand[] = [];
const noReplies: (Sankey | { error: string })[] = [];

export function FateTab({ request, runA, index, time_h, win = null, component, node, zones: drawn, composites = [], compare = noCompare }: Props) {
  // A composite is read with its current definition; the component follows the result canvas.
  const [chosen, setChosen] = useState<string>("");
  const composite = composites.find((c) => c.id === chosen);
  const quantityId = useId(),
    againstId = useId();
  const [view, setView] = useState<"fate" | "flow">("fate");
  const [scope, setScope] = useState<"plant" | "zone" | "node">("plant");
  const [level, setLevel] = useState<FlowLevel | null>(null);
  const [mode, setMode] = useState<"point" | "window">("point");
  const [cmp, setCmp] = useState<"off" | "overlay" | "side">("overlay");
  const [against, setAgainst] = useState("");
  const [present, setPresent] = useState<"chart" | "table">("chart");
  const [exportError, setExportError] = useState<string | null>(null);
  const figures = useRef<HTMLDivElement>(null),
    legendRef = useRef<HTMLUListElement>(null);
  const viewId = useId(),
    scopeId = useId(),
    levelId = useId(),
    modeId = useId(),
    cmpId = useId(),
    presentId = useId();
  const cumulative = mode === "window";
  // Amounts start at the time bar's window when one is set, else at the first saved point.
  const start = cumulative && win ? win[0] : null;
  const blocked = cumulative && (start !== null ? start >= time_h : index === 0);
  const from = cumulative ? (start !== null ? { from_h: start } : { from_index: 0 }) : {};
  const what = composite ? { composite } : { component };
  const reply = useQuery<Sankey>(request, "run-sankey", blocked ? null : { run_id: runA, ...what, index, ...from }, { keep: true });

  // Comparison runs: one dashed on A's layout, or each in its own panel at one scale.
  const usable = compare.filter((c) => c.index !== null && !(cumulative && start === null && c.index === 0));
  const pick = usable.find((c) => c.letter === against) ?? usable[0];
  const chosenRuns = cmp === "off" || !pick ? [] : cmp === "overlay" ? [pick] : usable;
  const safe = useMemo<Request>(
    () => (op, a, signal) => request(op, a, signal).catch((e: unknown) => (signal?.aborted ? Promise.reject(e) : { error: e instanceof Error ? e.message : String(e) })),
    [request],
  );
  const others = useQueries<Sankey | { error: string }>(safe, "run-sankey", blocked || !chosenRuns.length ? null : chosenRuns.map((c) => ({ run_id: c.run_id, ...what, index: c.index, ...from })));
  // Hold the last comparison while the next point loads, as the A query does.
  const held = useRef<{ letters: string; value: (Sankey | { error: string })[] } | null>(null);
  const letters = chosenRuns.map((c) => c.letter).join();
  if (others.value) held.current = { letters, value: others.value };
  const otherReplies = held.current && held.current.letters === letters && chosenRuns.length ? held.current.value : noReplies;

  // Zones are the canvas's current ones, as the result canvas draws them; the run never froze them.
  const attach = useMemo(() => {
    const of = new Map((drawn ?? []).flatMap((z) => z.node_ids.map((id) => [id, z.id] as const)));
    return (r: Sankey): Sankey => {
      const nodes = r.nodes.map((n) => (n.role === "internal" && of.has(n.id) ? { ...n, zone: of.get(n.id) } : n));
      const used = new Set(nodes.map((n) => n.zone));
      return { ...r, nodes, zones: (drawn ?? []).filter((z) => used.has(z.id)).map((z) => ({ id: z.id, label: z.label, color: z.color ?? "neutral" })) };
    };
  }, [drawn]);
  const v = useMemo(() => (reply.value ? attach(reply.value) : reply.value), [reply.value, attach]);
  const zones = useMemo(() => new Map((v?.zones ?? []).map((z) => [z.id, z])), [v]);
  const zone = v?.nodes.find((n) => n.id === node.id)?.zone;
  const zoneLabel = zone ? zones.get(zone)?.label : undefined;
  const where = scope === "zone" && !zoneLabel ? "plant" : scope;
  const internal = v?.nodes.filter((n) => n.role === "internal") ?? [];
  // Many nodes read better by zone; the user's choice wins once made.
  const lvl: FlowLevel = zones.size ? (level ?? (internal.length > 12 ? "zone" : "node")) : "node";
  const analyse = useMemo(
    () => (r: Sankey) => {
      if (view === "flow") return { fate: null, flow: flowModel(r, lvl) };
      const set = new Set(where === "node" ? [node.id] : r.nodes.filter((n) => n.role === "internal" && (where === "plant" || n.zone === zone)).map((n) => n.id));
      return { fate: fate(r, set), flow: null };
    },
    [view, lvl, where, node.id, zone],
  );
  const runs = useMemo(() => {
    if (!v) return { list: [] as Run[], problems: [] as string[] };
    const list: Run[] = [{ letter: "A", run_id: runA, v, ...analyse(v) }];
    const problems: string[] = [];
    otherReplies.forEach((r, j) => {
      const c = chosenRuns[j];
      if (!c) return;
      if ("error" in r) problems.push(c.letter + "：" + r.error);
      else if (r.amount_unit !== v.amount_unit) problems.push(c.letter + "：物质单位 " + r.amount_unit + " 与 A 的 " + v.amount_unit + " 不同");
      else {
        const b = attach(r);
        list.push({ letter: c.letter, run_id: c.run_id, v: b, ...analyse(b) });
      }
    });
    return { list, problems };
  }, [v, otherReplies, analyse, attach, runA]);
  const [A, B0] = runs.list;
  const words = useWords();
  // Each panel's peers are the other panels, so all share the smallest scale.
  const peers = useMemo(
    () => new Map(runs.list.map((r) => [r.letter, { fates: runs.list.filter((x) => x !== r && x.fate).map((x) => x.fate!), flows: runs.list.filter((x) => x !== r && x.flow).map((x) => x.flow!) }])),
    [runs],
  );
  const model = A?.fate ?? null,
    flow = A?.flow ?? null;
  const ghostFate = useMemo(() => (cmp === "overlay" && B0?.fate ? { letter: B0.letter, data: B0.fate } : undefined), [cmp, B0]);
  const ghostFlow = useMemo(() => (cmp === "overlay" && B0?.flow ? { letter: B0.letter, model: B0.flow } : undefined), [cmp, B0]);
  const side = cmp === "side" && runs.list.length > 1;
  const total = Math.max(0, ...runs.list.map((r) => r.fate?.total ?? r.flow?.total ?? 0));
  const scale = v ? scaleOf(v.amount_unit, total) : null;
  const unit = scale && v ? scale.unit + (v.mode === "point" ? "/h" : "") : "";
  // Categories of every run drawn, so a term only B has still finds its colour in the legend.
  const cats = new Set(
    (side ? runs.list : runs.list.slice(0, 1)).flatMap(({ fate: m, flow: f }) =>
      m
        ? [...m.sources, ...m.sinks].map((t) => t.cat)
        : f
          ? ["in", "out", ...(f.live.some((e) => f.groups.get(e.a)?.role === "internal" && f.groups.get(e.b)?.role === "internal") ? ["near"] : []), ...[...f.src, ...f.snk].map((t) => t.cat)]
          : [],
    ),
  );
  const gap = model && model.residual !== null && model.total > 0 ? Math.abs(model.residual) / model.total : flow && v?.residual != null && flow.total > 0 ? Math.abs(v.residual) / flow.total : null;
  const split = model?.split ?? flow?.split ?? true;
  const centre = where === "node" ? node.label : where === "zone" ? zoneLabel! : "全厂";
  const quantity = v ? (v.quantity?.label ?? v.component) : "";
  const when = (r: Sankey) => (r.mode === "window" ? hours(r.from_time_h) + " → " + hours(r.time_h) : hours(r.time_h));
  const caption = quantity + " · " + (view === "fate" ? centre + " 去向" : "流程");
  const rows = useMemo(() => (present === "table" ? mergeRows(runs.list.map((r) => (r.fate ? fateRows(r.fate) : flowRows(r.flow!, words.recycle)))) : []), [present, runs, words.recycle]);
  const shownLetters = runs.list.map((r) => r.letter);

  const exportAs = async (format: "svg" | "png") => {
    const host = figures.current;
    if (!host || !v) return;
    setExportError(null);
    try {
      const svgs = [...host.querySelectorAll<SVGSVGElement>("figure svg")];
      const figure = composeFigure(
        svgs.map((svg, i) => ({ heading: side ? runs.list[i].letter + " · " + when(runs.list[i].v) : undefined, svg })),
        {
          title: caption,
          subtitle: when(v) + " · " + unit + (v.mode === "point" ? " · 此刻速率" : " · 累计"),
          legend: legendOf(legendRef.current),
          runs: runs.list.map((r) => (runs.list.length > 1 ? r.letter + " · " : "") + "运行 " + r.run_id + (runs.list.length > 1 ? " · " + when(r.v) : "")),
        },
        host,
      );
      const at = (h?: number) => (h === undefined ? "" : Number(h.toPrecision(6)) + "h");
      const name = fileName([v.component, view, view === "fate" ? where : lvl, ...(v.mode === "window" ? [at(v.from_time_h) + "-" + at(v.time_h)] : [at(v.time_h)]), ...(runs.list.length > 1 ? [runs.list.map((r) => r.letter).join("")] : [])]);
      await exportFigure(figure, name, format);
    } catch (e) {
      setExportError("导出失败：" + (e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <div className={css.pane}>
      <div className={css.controls}>
        {composites.length > 0 && (
          <label className={css.quantity} htmlFor={quantityId}>
            <span>物质</span>
            <select id={quantityId} value={composite ? composite.id : ""} onChange={(e) => setChosen(e.target.value)}>
              <option value="">{component}</option>
              <optgroup label="合成量">
                {composites.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
        )}
        <SegmentedControl id={viewId} label="视图" value={view} onChange={(x) => setView(x as "fate" | "flow")}
          options={[{ value: "fate", label: "去向" }, { value: "flow", label: "流程" }]} />
        {view === "fate" ? (
          <SegmentedControl id={scopeId} label="范围" value={where} onChange={(x) => setScope(x as "plant" | "zone" | "node")}
            options={[{ value: "plant", label: "全厂" }, ...(zoneLabel ? [{ value: "zone", label: "本分区" }] : []), { value: "node", label: "此节点" }]} />
        ) : (
          zones.size > 0 && (
            <SegmentedControl id={levelId} label="层级" value={lvl} onChange={(x) => setLevel(x as FlowLevel)}
              options={[{ value: "node", label: "节点" }, { value: "zone", label: "分区" }]} />
          )
        )}
        <SegmentedControl id={modeId} label="读数" value={mode} onChange={(m) => setMode(m as "point" | "window")}
          options={[{ value: "point", label: "此刻速率" }, { value: "window", label: win ? "时间窗累计" : "累计" }]} />
        {compare.length > 0 && (
          <SegmentedControl id={cmpId} label="对照" value={cmp} onChange={(x) => setCmp(x as "off" | "overlay" | "side")}
            options={[{ value: "off", label: "仅 A" }, { value: "overlay", label: "叠加" }, { value: "side", label: "并排" }]} />
        )}
        {cmp === "overlay" && usable.length > 1 && (
          <label className={css.quantity} htmlFor={againstId}>
            <span>叠加</span>
            <select id={againstId} value={pick?.letter} onChange={(e) => setAgainst(e.target.value)}>
              {usable.map((c) => (
                <option key={c.letter} value={c.letter}>
                  {c.letter}
                </option>
              ))}
            </select>
          </label>
        )}
        <SegmentedControl id={presentId} label="呈现" value={present} onChange={(x) => setPresent(x as "chart" | "table")}
          options={[{ value: "chart", label: "图" }, { value: "table", label: "表" }]} />
      </div>
      {blocked ? (
        <p className={css.note}>{start !== null ? "累计量从时间窗起点 " + hours(start) + " 算起，请把时间条移到起点之后。" : "累计量从第一个保存点算起，请把时间条移到起点之后。"}</p>
      ) : reply.error ? (
        <p role="alert" className={css.error}>{reply.error}</p>
      ) : !v || !scale || !(model || flow) ? (
        <p role="status" className={css.note}>读取物料流…</p>
      ) : total <= 0 ? (
        <p className={css.note}>此时没有 {quantity} 的流入、生成或库存释放。</p>
      ) : (
        <>
          <div className={css.head}>
            <span>
              {quantity} · {when(v)}
            </span>
            <span>{unit}</span>
          </div>
          {cmp !== "off" && compare.length > 0 && usable.length < compare.length && (
            <p className={css.note}>{compare.filter((c) => !usable.includes(c)).map((c) => c.letter).join("、")} 在此时刻没有对齐的保存点。</p>
          )}
          {runs.problems.map((m) => (
            <p key={m} role="alert" className={css.error}>{m}</p>
          ))}
          {present === "table" ? (
            <SankeyTable rows={rows} letters={shownLetters} unit={unit} div={scale.div} caption={caption + " · " + when(v)} />
          ) : (
            <>
              <ul className={css.legend} aria-hidden="true" ref={legendRef}>
                {legend.filter(([c]) => cats.has(c)).map(([c, name]) => (
                  <li key={c}>
                    <i className={css[c]} />
                    {view === "flow" && c === "near" ? "节点之间" : name}
                  </li>
                ))}
                {(ghostFate || ghostFlow) && (
                  <li>
                    <i className={css.ghostKey} />
                    {B0.letter}
                  </li>
                )}
              </ul>
              <div ref={figures}>
                {side ? (
                  <div className={css.panels}>
                    {runs.list.map((r) => (
                      <section key={r.letter} className={css.panel} aria-label={r.letter}>
                        <h4>
                          {r.letter} <span>{when(r.v)}</span>
                        </h4>
                        {r.fate ? (
                          <Figure key={where + v.mode} data={r.fate} view={{ ...scale, unit }} centre={centre} peers={peers.get(r.letter)!.fates} />
                        ) : (
                          <FlowFigure key={lvl + v.mode} model={r.flow!} view={{ ...scale, unit }} zones={zones} title={r.letter + " " + quantity + " 流程"} peers={peers.get(r.letter)!.flows} />
                        )}
                      </section>
                    ))}
                  </div>
                ) : model ? (
                  <Figure key={where + v.mode} data={model} view={{ ...scale, unit }} centre={centre} ghost={ghostFate} />
                ) : (
                  flow && <FlowFigure key={lvl + v.mode} model={flow} view={{ ...scale, unit }} zones={zones} title={quantity + " 流程"} ghost={ghostFlow} />
                )}
              </div>
            </>
          )}
          <div className={css.tools}>
            <dl className={css.facts}>
              <div>
                <dt>闭合差</dt>
                <dd>{gap === null ? "—" : gap < 1e-4 ? "< 0.01%" : fmt(100 * gap, 2) + "%"}</dd>
              </div>
              <div>
                <dt>反应项</dt>
                <dd>{split ? (v.reaction_source === "none" ? "无反应节点" : "按冻结方程逐过程复算") : "按收支差，未拆分过程"}</dd>
              </div>
            </dl>
            {present === "table" ? (
              <CopyButton text={sankeyText(rows, shownLetters, unit, scale.div)} label="表格（制表符分隔）" />
            ) : (
              <div role="group" aria-label="导出报告图">
                <Button size="sm" variant="ghost" onClick={() => void exportAs("svg")}>
                  导出 SVG
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void exportAs("png")}>
                  导出 PNG
                </Button>
              </div>
            )}
          </div>
          {exportError && <p role="alert" className={css.error}>{exportError}</p>}
          {!split && v.reaction_note && <p className={css.note}>{v.reaction_note}</p>}
        </>
      )}
    </div>
  );
}
