// Heat maps of a run on the result card: every internal node over time for one component, or
// every component across the nodes at the current saved point. Values come from run-result
// curve and frame replies; each component row has its own scale because units differ. With
// comparison runs the map shows one of B–F on A's scale, or its difference from A at A's saved
// points on a scale centred on zero.
import { useId, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { cellValue, query, useQueries, type Cell, type Comparison, type Frame, type Request } from "./resultData";
import type { Comparand } from "./sankeyCompare";
import { clamp, finite, fmt, hours, logSpan, useWidth } from "./resultFormat";
import type { Graph } from "./canvasGraph";
import css from "./HeatTab.module.css";

/** At most this many rows are drawn; larger grids are read by zone or node instead. */
const maxRows = 40;

/** A value scale, or for a difference one symmetric about zero (`diff`). */
type Scale = { lo: number; hi: number; log: boolean; diff?: boolean };
function scaleOf(values: (number | null)[], diff = false): Scale {
  const ok = values.filter(finite);
  if (diff) {
    const m = ok.length ? Math.max(...ok.map(Math.abs)) : 0;
    return { lo: -m, hi: m, log: false, diff: true };
  }
  const lo = ok.length ? Math.min(...ok) : 0,
    hi = ok.length ? Math.max(...ok) : 1;
  return { lo, hi, log: lo > 0 && hi / lo > logSpan };
}
/** Where a value sits on its scale: 0 to 1, or −1 to 1 for a difference. */
function share(s: Scale, v: number | null) {
  if (!finite(v)) return null;
  if (s.diff) return s.hi > 0 ? v / s.hi : 0;
  if (s.log) return (Math.log10(v) - Math.log10(s.lo)) / (Math.log10(s.hi) - Math.log10(s.lo) || 1);
  return s.hi > s.lo ? (v - s.lo) / (s.hi - s.lo) : 0.5;
}
const mix = (token: string, t: number, floor: number) =>
  `color-mix(in oklab, var(${token}) ${Math.round(floor + (100 - floor) * clamp(t, 0, 1))}%, var(--dsw-alias-bg-layer-1))`;
/** One host token mixed into the surface; a difference runs from one token through the surface to another. */
const tint = (s: Scale, t: number) =>
  !s.diff ? mix("--dsw-alias-state-business-primary", t, 6) : t < 0 ? mix("--dsw-alias-state-business-primary", -t, 0) : mix("--dsw-alias-state-warn-primary", t, 0);

/** What the map shows: run A, one comparison run, or that run minus A. */
type Show = { k: number; letter: string; diff: boolean } | null;
/** One saved point of A with the comparison runs' values matched to it. */
type Point = { index: number; time_h: number; a: number | null; g: (number | null)[] };
const shown = (show: Show, r: { a: number | null; g: (number | null)[] }) => {
  if (!show) return r.a;
  const v = r.g[show.k] ?? null;
  return !show.diff ? v : finite(v) && finite(r.a) ? v - r.a : null;
};
const signedFmt = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + fmt(Math.abs(v));

type Props = {
  request: Request;
  runA: string;
  graph: Graph;
  frame: Frame;
  component: string;
  components: string[];
  expected_hash?: string;
  /** Comparison runs B–F in order, with their artifact hashes when the canvas pinned them. */
  compare: Comparand[];
  compare_hashes?: string[];
  win: [number, number] | null;
  current: string;
  select: (next: { type: "node"; id: string }) => void;
  setIndex: (i: number) => void;
  setComponent: (c: string) => void;
};

function Ramp({ s, unit }: { s: Scale; unit: string }) {
  return (
    <span className={css.ramp}>
      <small>{s.diff ? signedFmt(-s.hi) : fmt(s.lo, 3)}</small>
      <i className={clsx(s.diff && css.diverging)} />
      <small>
        {s.diff ? signedFmt(s.hi) : fmt(s.hi, 3)} {unit}
        {s.log ? " · 对数" : ""}
      </small>
    </span>
  );
}

type Nodes = { id: string; label: string }[];

/** The comparison runs a query names, for a curve or frame read alongside A. */
const compareArgs = (p: Props) =>
  p.compare.length ? { compare_run_ids: p.compare.map((c) => c.run_id), compare_hashes: p.compare_hashes } : {};

type GroupCurveReply = { rows: { index: number; time_h: number; a: number | null; groups?: Cell[] }[]; comparisons?: Comparison[] };

function NodesOverTime(p: Props & { nodes: Nodes; show: Show }) {
  const list = p.nodes.map((n) =>
    query({ mode: "curve", run_id: p.runA, metric: "node", object_id: n.id, component: p.component, expected_hash: p.expected_hash, from_h: p.win?.[0], to_h: p.win?.[1], ...compareArgs(p) }),
  );
  const curves = useQueries<GroupCurveReply>(p.request, "run-result", list);
  const rows = useMemo(
    () => curves.value?.map((c) => c.rows.map((r): Point => ({ index: r.index, time_h: r.time_h, a: r.a, g: (r.groups ?? []).map(cellValue) }))),
    [curves.value],
  );
  // A comparison that does not reach this window at all is named rather than drawn blank.
  const off = p.show && curves.value?.map((c) => c.comparisons?.[p.show!.k]).find((c) => c && c.status !== "ok");
  // The measured box stays mounted while the curves load, so the width is known when they arrive.
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  return (
    <div ref={box}>
      {curves.error ? (
        <p role="alert" className={css.error}>{curves.error}</p>
      ) : !rows ? (
        <p role="status" className={css.note}>读取各节点曲线…</p>
      ) : (
        <>
          <TimeMap {...p} rows={rows} width={width} />
          {off && <p className={css.note}>{p.show!.letter}：{off.reason ?? "与 A 不可比"}</p>}
        </>
      )}
    </div>
  );
}

function TimeMap(p: Props & { nodes: Nodes; rows: Point[][]; width: number; show: Show }) {
  const { nodes, component, frame, rows, show } = p;
  // A value map shares one scale across A and every comparison, so switching runs compares colours.
  const s = useMemo(
    () => (show?.diff ? scaleOf(rows.flat().map((r) => shown(show, r)), true) : scaleOf(rows.flat().flatMap((r) => [r.a, ...r.g]))),
    [rows, show],
  );
  const [hover, setHover] = useState<{ l: number; c: number } | null>(null);
  // Taller rows when the card is enlarged; a small model still gets a readable band per node.
  const height = clamp(nodes.length * (p.width > 600 ? 28 : 14), 150, p.width > 600 ? 520 : 260);
  const cols = rows[0]?.length ?? 0;
  const t0 = rows[0]?.[0]?.time_h ?? 0,
    t1 = rows[0]?.[cols - 1]?.time_h ?? 1;
  const nowX = clamp((frame.frame.time_h - t0) / (t1 - t0 || 1), 0, 1);
  // Each saved point owns the span to the midpoints with its neighbours, so a comparison's extra
  // first and last points sit at their own times rather than stretching the grid.
  const bounds = useMemo(() => {
    const t = rows[0]?.map((r) => r.time_h) ?? [];
    const x = (h: number) => (cols * (h - t0)) / (t1 - t0 || 1);
    return t.map((h, c) => [c ? x((t[c - 1] + h) / 2) : 0, c < t.length - 1 ? x((h + t[c + 1]) / 2) : cols]);
  }, [rows, cols, t0, t1]);
  const at = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * cols;
    const c = bounds.findIndex(([, right]) => x < right);
    return {
      c: c < 0 ? cols - 1 : c,
      l: clamp(Math.floor(((e.clientY - r.top) / r.height) * nodes.length), 0, nodes.length - 1),
    };
  };
  const cell = hover && rows[hover.l]?.[hover.c];
  const what = !show ? component : show.diff ? component + " · " + show.letter + " − A" : component + " · " + show.letter;
  const reading = (r: Point) => {
    const v = shown(show, r);
    if (!show?.diff) return v === null ? "无值" : fmt(v) + " " + frame.frame.unit;
    return v === null ? "无对照值" : signedFmt(v) + " " + frame.frame.unit + "（A " + fmt(r.a) + "，" + show.letter + " " + fmt(r.g[show.k]) + "）";
  };
  return (
    <figure className={css.figure}>
      <figcaption className={css.caption}>
        <span>
          {what} · {hours(t0)} → {hours(t1)}
        </span>
        <Ramp s={s} unit={frame.frame.unit} />
      </figcaption>
      <div className={css.grid} style={{ gridTemplateRows: `repeat(${nodes.length}, minmax(10px, 1fr))`, height }}>
        {nodes.map((n, l) => (
          <button key={n.id} type="button" className={css.rowName} style={{ gridRow: l + 1 }} aria-current={n.id === p.current || undefined}
            title={n.label} onClick={() => p.select({ type: "node", id: n.id })}>
            {n.label}
          </button>
        ))}
        <svg
          className={css.time}
          style={{ gridRow: "1 / " + (nodes.length + 1) }}
          viewBox={"0 0 " + Math.max(1, cols) + " " + nodes.length}
          preserveAspectRatio="none"
          role="img"
          aria-label={"各节点 " + what + " 随时间的热力图，" + hours(t0) + " 至 " + hours(t1) + "。点击跳到该节点和时刻"}
          onMouseMove={(e) => setHover(at(e))}
          onMouseLeave={() => setHover(null)}
          onClick={(e) => {
            const { l, c } = at(e);
            const row = rows[l]?.[c];
            if (row) p.setIndex(row.index);
            p.select({ type: "node", id: nodes[l].id });
          }}
        >
          <g shapeRendering="crispEdges">
            {rows.map((row, l) =>
              row.map((r, c) => {
                const t = share(s, shown(show, r));
                const [left, right] = bounds[c] ?? [c, c + 1];
                return <rect key={l + ":" + c} x={left} y={l} width={right - left + 0.02} height={0.94} className={t === null ? css.missing : undefined} style={t === null ? undefined : { fill: tint(s, t) }} />;
              }),
            )}
          </g>
          {nodes.map((n, l) => n.id === p.current && <rect key="sel" x={0} y={l} width={cols} height={0.94} className={css.selected} vectorEffect="non-scaling-stroke" />)}
          <path d={`M${nowX * cols} 0V${nodes.length}`} className={css.now} vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className={css.axis}>
        <span>{hours(t0)}</span>
        <output>{cell && hover ? nodes[hover.l].label + " · " + hours(cell.time_h) + " · " + reading(cell) : ""}</output>
        <span>{hours(t1)}</span>
      </div>
    </figure>
  );
}

function ComponentsAcrossNodes(p: Props & { nodes: Nodes; show: Show }) {
  const { nodes, frame, show } = p;
  const index = frame.frame.index;
  const list = p.components.map((component) => query({ mode: "frame", run_id: p.runA, component, index, expected_hash: p.expected_hash, limit: 500, ...compareArgs(p) }));
  const frames = useQueries<Frame>(p.request, "run-result", list);
  const [hover, setHover] = useState<string | null>(null);
  const table = useMemo(
    () =>
      frames.value?.map((f, k) => {
        const points = nodes.map((n) => {
          const r = f.rows.find((x) => x.kind === "node" && x.id === n.id);
          return { a: r?.a ?? null, g: r?.groups ?? [] };
        });
        const values = points.map((r) => shown(show, r));
        // Each row keeps its own scale; a value row spans A and the comparisons so runs share colours.
        const s = show?.diff ? scaleOf(values, true) : scaleOf(points.flatMap((r) => [r.a, ...r.g]));
        return { component: p.components[k], unit: f.frame.unit, values, s };
      }) ?? [],
    [frames.value, nodes, p.components, show],
  );
  const off = show && frames.value?.[0]?.frame.groups?.[show.k];
  if (frames.error) return <p role="alert" className={css.error}>{frames.error}</p>;
  if (!frames.value) return <p role="status" className={css.note}>读取各组分…</p>;
  const pick = hover ? hover.split("|") : null;
  const row = pick && table.find((r) => r.component === pick[0]);
  const col = pick ? nodes.findIndex((n) => n.id === pick[1]) : -1;
  const value = (v: number | null) => (v === null ? "无值" : show?.diff ? signedFmt(v) : fmt(v));
  return (
    <figure className={css.figure}>
      <figcaption className={css.caption}>
        <span>各组分 · {show ? (show.diff ? show.letter + " − A · " : show.letter + " · ") : ""}{hours(frame.frame.time_h)}</span>
        <span className={css.ramp}>
          <small>{show?.diff ? show.letter + " 较低" : "行内最低"}</small>
          <i className={clsx(show?.diff && css.diverging)} />
          <small>{show?.diff ? show.letter + " 较高" : "行内最高"}</small>
        </span>
      </figcaption>
      <div className={css.scroll}>
        <table className={css.matrix}>
          <thead>
            <tr>
              <th scope="col" />
              {nodes.map((n) => (
                <th key={n.id} scope="col" title={n.label} data-current={n.id === p.current || undefined}>
                  <span>{n.label}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.map((r) => (
              <tr key={r.component} data-current={r.component === p.component || undefined}>
                <th scope="row">
                  <span>{r.component}</span>
                  <small>{r.unit}</small>
                </th>
                {r.values.map((v, i) => {
                  const t = share(r.s, v);
                  const key = r.component + "|" + nodes[i].id;
                  return (
                    <td key={key}>
                      <button
                        type="button"
                        className={clsx(css.cell, t === null && css.missing)}
                        style={t === null ? undefined : { background: tint(r.s, t) }}
                        aria-label={nodes[i].label + " · " + r.component + " " + value(v) + " " + r.unit}
                        onMouseEnter={() => setHover(key)}
                        onFocus={() => setHover(key)}
                        onMouseLeave={() => setHover(null)}
                        onClick={() => {
                          p.setComponent(r.component);
                          p.select({ type: "node", id: nodes[i].id });
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <output className={css.readout}>
        {row && col >= 0
          ? nodes[col].label + " · " + row.component + " " + value(row.values[col]) + " " + row.unit + " · 行内 " + (row.s.diff ? "±" + fmt(row.s.hi, 3) : fmt(row.s.lo, 3) + "–" + fmt(row.s.hi, 3))
          : "点击格子切换到该组分和节点"}
      </output>
      {off && off.status !== "ok" && <p className={css.note}>{show!.letter}：{"reason" in off && off.reason ? off.reason : "此刻与 A 不可比"}</p>}
    </figure>
  );
}

export function HeatTab(p: Props) {
  const [mode, setMode] = useState<"time" | "components">("time");
  const [run, setRun] = useState("A");
  const [reading, setReading] = useState<"value" | "diff">("value");
  const modeId = useId(), runId = useId(), readingId = useId();
  const k = p.compare.findIndex((c) => c.letter === run);
  const show: Show = k < 0 ? null : { k, letter: run, diff: reading === "diff" };
  const all = useMemo(
    () => p.graph.nodes.filter((n) => ["tank", "asm1", "udm"].includes(n.type)).map((n) => ({ id: n.id, label: String(n.data.label || n.id) })),
    [p.graph.nodes],
  );
  const nodes = useMemo(() => all.slice(0, maxRows), [all]);
  return (
    <div className={css.pane}>
      <div className={css.controls}>
        <SegmentedControl id={modeId} label="热力图" value={mode} onChange={(m) => setMode(m as "time" | "components")}
          options={[{ value: "time", label: "节点 × 时间" }, { value: "components", label: "组分 × 节点" }]} />
        {p.compare.length > 0 && (
          <SegmentedControl id={runId} label="运行" value={show ? run : "A"} onChange={setRun}
            options={[{ value: "A", label: "A" }, ...p.compare.map((c) => ({ value: c.letter, label: c.letter }))]} />
        )}
        {show && (
          <SegmentedControl id={readingId} label="读数" value={reading} onChange={(m) => setReading(m as "value" | "diff")}
            options={[{ value: "value", label: "数值" }, { value: "diff", label: show.letter + " − A" }]} />
        )}
      </div>
      {!nodes.length ? (
        <p className={css.note}>运行中没有内部节点。</p>
      ) : mode === "time" ? (
        <NodesOverTime {...p} nodes={nodes} show={show} />
      ) : (
        <ComponentsAcrossNodes {...p} nodes={nodes} show={show} />
      )}
      {all.length > maxRows && <p className={css.note}>只画前 {maxRows} 个内部节点。</p>}
    </div>
  );
}
