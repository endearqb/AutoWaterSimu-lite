// The card for the selected node or edge on the result canvas: its curve, mass balance, fate, layer
// profile, benchmark check and raw saved points. It reads the same frozen runs as the canvas.
import { useResultDraft } from "./resultDrafts";
import WindowStatistics from "./WindowStatistics";
import EngineeringReadout from "./EngineeringReadout";
import { FateTab } from "./FateTab";
import type { Comparand } from "./sankeyCompare";
import { HeatTab } from "./HeatTab";
import React, { useId, useMemo, useState } from "react";
import clsx from "clsx";
import { SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import OverflowTabs from "./OverflowTabs";
import { Bars, Boxes, Chart, type BarRow, type Series } from "./ResultChart";
import { Bsm1Report, type BenchmarkResult } from "./Bsm1Report";
import { Bsm1WeatherReport, type WeatherResult } from "./Bsm1WeatherReport";
import { Diff, RawPoint } from "./ResultPanel";
import { GroupCurveTab, GroupDataTab, GroupEdgeTab } from "./ResultGroups";
import type { Graph, GraphEdge, GraphNode } from "./canvasGraph";
import { query, useQueries, useQuery, type Curve, type CurveRow, type Frame, type Group, type Request, type Source } from "./resultData";
import { clamp, finite, fmt, hours, logSpan, percent, signed } from "./resultFormat";
import { weatherOf } from "../shared/bsm1-weather.js";
import glass from "./liquidGlass.module.css";
import css from "./ResultCard.module.css";
import { useWords } from "./vocabulary";

export type Focus =
  | { type: "node"; node: GraphNode; metric: string; label: string; kind: string }
  | { type: "edge"; edge: GraphEdge; metric: null; label: string; kind: string }
  | { type: "transfer"; edge: GraphEdge; metric: string; label: string; kind: string };
type Tab = "statistics" | "engineering" | "curve" | "balance" | "fate" | "heat" | "profile" | "verify" | "data";
/** The digests a query pins, and in a group query the comparison runs themselves. */
type Hashes = { expected_hash?: string; compare_hash?: string; compare_run_ids?: string[]; compare_hashes?: string[] };
export type Props = {
  request: Request;
  focus: Focus;
  graph: Graph;
  frame: Frame;
  runA: string;
  runB: string | null;
  sources: Source[];
  hashes: Hashes;
  /** changed: the computed input differs from run A's, not only the layout. */
  runRevision: { a?: number; b?: number; model: number; changed: boolean };
  component: string;
  components: string[];
  materials: string[];
  setComponent: (c: string) => void;
  win: [number, number] | null;
  setWin: (w: [number, number] | null) => void;
  seek: (t: number) => void;
  step: (d: number) => void;
  setIndex: (i: number) => void;
  select: (next: { type: "node" | "edge"; id: string }) => void;
  family?: string;
  weatherRuns: boolean;
  onClose: () => void;
  diffCount?: number;
  /** Comparison runs B–F when A is read against two or more of them; empty otherwise. */
  groups: Group[];
  /** Model revision each run was computed from, by run ID. */
  revisions: Record<string, number | undefined>;
};

const seriesOf = (rows: CurveRow[], b: boolean): Series[] => [
  { key: "a", name: b ? "A" : "本次", tone: "a", points: rows.map((r) => ({ t: r.time_h, v: r.a, gap: r.a_gap_before })) },
  ...(b ? [{ key: "b", name: "B", tone: "b" as const, points: rows.map((r) => ({ t: r.time_h, v: r.b ?? null, gap: r.b_gap_before })) }] : []),
];

/** Ten-layer chains and other stacks: nodes named L1…Ln, in layer order. */
function layersOf(g: Graph) {
  const layers = g.nodes
    .map((n) => ({ n, k: /^L(\d+)$/.exec(n.id)?.[1] }))
    .filter((v): v is { n: GraphNode; k: string } => !!v.k)
    .sort((x, y) => Number(x.k) - Number(y.k))
    .map((v) => v.n);
  return layers.length >= 3 ? layers : [];
}

function Stats({ frame, focus, b, summary, load, loadPoint, setIndex, unit }: { frame: Frame; focus: Focus; b: boolean; summary?: Curve; load: boolean; loadPoint?: CurveRow; setIndex: (i: number) => void; unit: string }) {
  const id = focus.type === "node" ? focus.node.id : focus.edge.id;
  const kind = focus.type === "node" ? "node" : focus.type;
  const row = frame.rows.find((r) => r.kind === kind && r.id === id);
  const cur = load ? loadPoint : row;
  const av = cur?.a ?? null,
    bv = cur && "b" in cur ? (cur.b ?? null) : null;
  if (b) {
    const d = finite(av) && finite(bv) ? bv - av : null,
      p = unit === "°C" ? null : percent(av, bv);
    return (
      <div className={clsx(css.stats, css.cmp)}>
        <div>
          <small>
            <i className={clsx(css.key, css.a)} />A
          </small>
          <b>{fmt(av)}</b>
        </div>
        <div>
          <small>
            <i className={clsx(css.key, css.b)} />B
          </small>
          <b>{fmt(bv)}</b>
        </div>
        <div>
          <small>B−A</small>
          <b>
            {d === null ? "—" : (d > 0 ? "▲ " : d < 0 ? "▼ " : "") + fmt(Math.abs(d), 3)}
          </b>
          <span>{unit === "°C" ? "°C" : p === null ? (d !== null && av === 0 ? "基准为零" : "—") : signed(p, 2) + "%"}</span>
        </div>
      </div>
    );
  }
  const peak = summary?.rows.find((r) => (r as { stat?: string }).stat === "peak_a");
  const final = summary?.rows.find((r) => (r as { stat?: string }).stat === "final");
  return (
    <div className={css.stats}>
      <div className={css.hero}>
        <small>{hours(frame.frame.time_h)}</small>
        <b>{fmt(av)}</b>
        <span>{unit}</span>
      </div>
      {(
        [
          ["峰值", peak],
          ["终值", final],
        ] as [string, CurveRow | undefined][]
      ).map(([name, r]) =>
        r ? (
          <button key={name} type="button" onClick={() => setIndex(r.index)} aria-label={name + " " + fmt(r.a) + " " + unit + "，" + hours(r.time_h) + "，跳到此保存点"}>
            <small>{name}</small>
            <b>{fmt(r.a)}</b>
            <span>{hours(r.time_h)}</span>
          </button>
        ) : (
          <div key={name}>
            <small>{name}</small>
            <b>—</b>
          </div>
        ),
      )}
    </div>
  );
}

function CurveTab(p: Props & { metric: string; setMetric: (m: string) => void }) {
  const words = useWords();
  const { request, focus, frame, runA, runB, hashes, component, win } = p;
  const object_id = focus.type === "node" ? focus.node.id : focus.edge.id;
  const base = query({ run_id: runA, compare_run_id: runB, metric: p.metric, component, object_id, ...hashes });
  const windowed = query({ ...base, from_h: win?.[0], to_h: win?.[1] });
  const curve = useQuery<Curve>(request, "run-result", { ...windowed, mode: "curve" }, { allPages: true, keep: true });
  const summary = useQuery<Curve>(request, "run-result", { ...windowed, mode: "summary" }, { allPages: true, keep: true });
  // The exact value at the playhead for outlets, whose concentration is a flow-weighted mix.
  const point = useQuery<Curve>(request, "run-result", focus.type === "node" && p.metric === "load" ? { ...base, mode: "point", index: frame.frame.index } : null);
  const unit = curve.value?.selection.unit ?? (focus.type === "transfer" ? frame.frame.transfer_unit : frame.frame.unit);
  const allowed = focus.type === "transfer" ? Object.keys(p.graph.metadata?.transfer_groups?.[focus.edge.data?.group ?? ""]?.flux_g_h ?? {}) : p.components;
  const outlet = focus.type === "node" && p.metric !== "node";
  return (
    <div className={css.pane}>
      {outlet && frame.frame.quantity_class!=="intensive" && (
        <div className={css.switch} role="group" aria-label={words.effluent + "指标"}>
          {[
            ["effluent", "浓度"],
            ["load", "负荷"],
          ].map(([m, name]) => (
            <button key={m} type="button" aria-pressed={p.metric === m} onClick={() => p.setMetric(m)}>
              {name}
            </button>
          ))}
        </div>
      )}
      {focus.type === "transfer" && !allowed.includes(component) ? (
        <p className={css.note}>此传质组不含 {component}。</p>
      ) : (
        <>
          <Stats frame={frame} focus={focus} b={!!runB} summary={summary.value} load={p.metric === "load"} loadPoint={point.value?.rows[0]} setIndex={p.setIndex} unit={unit} />
          {curve.value?.selection.formula && <p className={css.note}>{curve.value.selection.label} · {curve.value.selection.formula}</p>}
          {curve.error ? (
            <p role="alert" className={css.error}>{curve.error}</p>
          ) : curve.value ? (
            <Chart
              series={seriesOf(curve.value.rows, !!runB)}
              now={frame.frame.time_h}
              unit={unit}
              label={component + " · " + unit}
              describe={focus.label + " " + component + " 曲线"}
              onPick={(t) => {
                const r = curve.value!.rows.reduce((x, y) => (Math.abs(y.time_h - t) < Math.abs(x.time_h - t) ? y : x));
                p.setIndex(r.index);
              }}
              onWindow={p.setWin}
              onStep={p.step}
            />
          ) : (
            <p role="status" className={css.note}>读取曲线…</p>
          )}
          {win && (
            <p className={css.note}>
              时间窗 {hours(win[0])} – {hours(win[1])} ·{" "}
              <button type="button" className={css.link} onClick={() => p.setWin(null)}>
                全部时间
              </button>
            </p>
          )}
        </>
      )}
      <div className={css.chips} role="group" aria-label="组分">
        {p.components.map((c) => (
          <button key={c} type="button" aria-pressed={c === component} disabled={!allowed.includes(c)} onClick={() => p.setComponent(c)}>
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}
function EdgeTab({ frame, focus, runB, graph, select }: Props & { focus: Extract<Focus, { type: "edge" }> }) {
  const r = frame.rows.find((x) => x.kind === "edge" && x.id === focus.edge.id);
  const name = (id: string) => String(graph.nodes.find((n) => n.id === id)?.data.label ?? id);
  const d = r && finite(r.a) && finite(r.b) ? r.b - r.a : null;
  return (
    <div className={css.pane}>
      <div className={clsx(css.stats, runB && css.cmp)}>
        <div className={runB ? undefined : css.hero}>
          <small>{runB ? "A" : hours(frame.frame.time_h)}</small>
          <b>{fmt(r?.a)}</b>
          <span>m³/h</span>
        </div>
        {runB && (
          <>
            <div>
              <small>B</small>
              <b>{fmt(r?.b)}</b>
              <span>m³/h</span>
            </div>
            <div>
              <small>B−A</small>
              <b>{signed(d)}</b>
              <span>m³/h</span>
            </div>
          </>
        )}
      </div>
      <div className={css.ends}>
        {[focus.edge.source, focus.edge.target].map((id, i) => (
          <button key={id} type="button" onClick={() => select({ type: "node", id })}>
            <small>{i ? "终点" : "起点"}</small>
            <b>{name(id)}</b>
          </button>
        ))}
      </div>
    </div>
  );
}

type Mass = {
  index: number;
  time_h: number;
  count: number;
  component: string;
  amount_unit: string;
  concentration_unit: string;
  nodes: { id: string; inventory: number; volume: number; concentration: number }[];
  edges: { id: string; from: string; to: string; kind: string; rate: number }[];
};
function BalanceTab({ request, runA, frame, component, focus, graph, select }: Props & { focus: Extract<Focus, { type: "node" }> }) {
  const words = useWords();
  const i = frame.frame.index,
    n = frame.frame.count;
  const around = [clamp(i - 1, 0, n - 1), i, clamp(i + 1, 0, n - 1)];
  const all = useQueries<Mass>(request, "run-mass", around.map((index) => ({ run_id: runA, index, component })));
  if (all.error) return <p role="alert" className={css.error}>{all.error}</p>;
  if (!all.value) return <p role="status" className={css.note}>读取库存与通量…</p>;
  const [prev, cur, next] = all.value;
  const id = focus.node.id;
  const inv = (m: Mass) => m.nodes.find((x) => x.id === id)?.inventory ?? NaN;
  const dt = next.time_h - prev.time_h;
  const dMdt = dt > 0 ? (inv(next) - inv(prev)) / dt : null;
  const name = (x: string) => String(graph.nodes.find((v) => v.id === x)?.data.label ?? x);
  const adjacent = cur.edges.filter((e) => e.from === id || e.to === id);
  const rows = (kind: string): BarRow[] =>
    adjacent
      .filter((e) => e.kind === kind)
      .map((e) => ({
        key: e.id,
        name: e.to === id ? "← " + name(e.from) : "→ " + name(e.to),
        value: e.to === id ? e.rate : -e.rate,
        onClick: () => select({ type: "edge", id: e.id }),
      }));
  const net = adjacent.reduce((s, e) => s + (e.to === id ? e.rate : -e.rate), 0);
  const unit = cur.amount_unit + "/h";
  const groups = [
    { name: words.flow, rows: rows("水力") },
    { name: "传质", rows: [...rows("传质"), ...rows("边界传质")] },
    { name: "反应", rows: dMdt === null ? [] : [{ key: "reaction", name: "反应（含积分残差）", value: dMdt - net }] },
    { name: "", rows: dMdt === null ? [] : [{ key: "total", name: "库存变化 dM/dt", value: dMdt, total: true }] },
  ].filter((g) => g.rows.length);
  const here = cur.nodes.find((x) => x.id === id);
  return (
    <div className={css.pane}>
      {!here ? (
        <p className={css.note}>此节点不在运行的内部节点中。</p>
      ) : (
        <>
          <Bars groups={groups} unit={unit} caption={component + " · " + hours(cur.time_h)} />
          <p className={css.note}>
            右侧为流入或生成，左侧为流出或消耗；各项合计等于 dM/dt。当前库存 {fmt(here.inventory, 5)} {cur.amount_unit}，容积 {fmt(here.volume)} m³。
            {frame.sources.length > 1 && " 库存与通量按运行 A。"}
          </p>
        </>
      )}
    </div>
  );
}
function ProfileTab({ request, runA, frame, component, focus, graph, hashes, select, win, setIndex }: Props & { focus: Extract<Focus, { type: "node" }> }) {
  const layers = layersOf(graph);
  const list = layers.map((n) => query({ mode: "curve", run_id: runA, metric: "node", object_id: n.id, component, expected_hash: hashes.expected_hash, from_h: win?.[0], to_h: win?.[1] }));
  const curves = useQueries<Curve>(request, "run-result", list);
  const value = (id: string) => frame.rows.find((r) => r.kind === "node" && r.id === id)?.a ?? null;
  const now = layers.map((n) => value(n.id));
  const ok = now.filter(finite);
  const hi = ok.length ? Math.max(...ok) : 1;
  const heat = useMemo(() => {
    const rows = curves.value?.map((c) => c.rows) ?? [];
    const vals = rows.flat().map((r) => r.a).filter(finite);
    return { rows, lo: vals.length ? Math.min(...vals) : 0, hi: vals.length ? Math.max(...vals) : 1 };
  }, [curves.value]);
  const log = heat.lo > 0 && heat.hi / heat.lo > logSpan;
  const f = (v: number | null) => (!finite(v) ? null : log ? (Math.log10(v) - Math.log10(heat.lo)) / (Math.log10(heat.hi) - Math.log10(heat.lo) || 1) : (v - heat.lo) / (heat.hi - heat.lo || 1));
  const cols = heat.rows[0]?.length ?? 0;
  const t0 = heat.rows[0]?.[0]?.time_h ?? 0,
    t1 = heat.rows[0]?.[cols - 1]?.time_h ?? 1;
  const nowX = clamp((frame.frame.time_h - t0) / (t1 - t0 || 1), 0, 1);
  return (
    <div className={css.pane}>
      <div className={css.layers} role="list" aria-label={"各层 " + component + " · " + hours(frame.frame.time_h)}>
        <div className={css.layerHead}>
          <span>{hours(frame.frame.time_h)}</span>
          <span>{frame.frame.unit + (log ? " · 对数" : "")}</span>
        </div>
        {layers.map((n, k) => (
          <button key={n.id} type="button" role="listitem" className={css.layer} aria-current={n.id === focus.node.id || undefined} onClick={() => select({ type: "node", id: n.id })}>
            <span>{n.id}</span>
            <span className={css.layerBar}>
              <i style={{ width: Math.max(1.5, 100 * clamp((heat.rows.length ? f(now[k]) : (now[k] ?? 0) / (hi || 1)) ?? 0, 0, 1)) + "%" }} />
            </span>
            <b>{fmt(now[k])}</b>
          </button>
        ))}
      </div>
      {curves.error ? (
        <p role="alert" className={css.error}>{curves.error}</p>
      ) : !curves.value ? (
        <p role="status" className={css.note}>读取各层曲线…</p>
      ) : (
        <figure className={css.heat}>
          <figcaption>
            <span>
              各层随时间 · {component}
              {log ? " · 对数色阶" : ""}
            </span>
            <span className={css.ramp}>
              <small>{fmt(heat.lo, 3)}</small>
              <i />
              <small>
                {fmt(heat.hi, 3)} {frame.frame.unit}
              </small>
            </span>
          </figcaption>
          <div className={css.heatGrid} style={{ gridTemplateColumns: "28px 1fr" }}>
            <div className={css.heatLabels}>
              {layers.map((n) => (
                <span key={n.id} data-current={n.id === focus.node.id || undefined}>
                  {n.id}
                </span>
              ))}
            </div>
            <svg
              viewBox={"0 0 " + Math.max(1, cols) + " " + layers.length}
              preserveAspectRatio="none"
              role="img"
              aria-label={"各层 " + component + " 热力图，" + hours(t0) + " 至 " + hours(t1) + "。点击跳到该层和时刻"}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const c = clamp(Math.floor(((e.clientX - r.left) / r.width) * cols), 0, cols - 1);
                const l = clamp(Math.floor(((e.clientY - r.top) / r.height) * layers.length), 0, layers.length - 1);
                const row = heat.rows[l]?.[c];
                if (row) setIndex(row.index);
                select({ type: "node", id: layers[l].id });
              }}
            >
              <g shapeRendering="crispEdges">
                {heat.rows.map((row, l) =>
                  row.map((r, c) => {
                    const v = f(r.a);
                    return (
                      <rect
                        key={l + ":" + c}
                        x={c}
                        y={l}
                        width={1.02}
                        height={0.94}
                        className={v === null ? css.cellMissing : css.cell}
                        style={v === null ? undefined : { fill: `color-mix(in oklab, var(--dsw-alias-state-business-primary) ${Math.round(8 + 92 * clamp(v, 0, 1))}%, var(--dsw-alias-bg-layer-1))` }}
                      />
                    );
                  }),
                )}
              </g>
              <path d={`M${nowX * cols} 0V${layers.length}`} className={css.heatNow} vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
          <div className={css.heatAxis}>
            <span>{hours(t0)}</span>
            <span>{hours(t1)}</span>
          </div>
        </figure>
      )}
    </div>
  );
}

const weatherLabel: Record<string, string> = { dry: "旱天", rain: "雨天", strm: "暴雨" };
type Ammonia = { source: { weather: string }; count: number; five: number[] | null; weighted: number | null };
function VerifyTab({ request, runA, runB, hashes, family, weatherRuns, sources, groups }: Props) {
  const steady = family === "bsm1_open_steady" || sources[0]?.steady_evaluation;
  const weather = sources[0]?.weather_evaluation ?? weatherOf(family);
  const single = !runB && groups.length < 2;
  const bench = useQuery<BenchmarkResult>(request, "run-result", single && steady ? { mode: "bsm1", run_id: runA, expected_hash: hashes.expected_hash } : null, { allPages: true });
  const replay=useQuery<{rows:{passed:boolean;points:number;flux_values:number;mixing_residuals?:Record<string,{unit:string;boundary:number;rate_per_h:number}>}[]}>(request,"run-result",
    single && !steady && sources[0]?.transport_audit ? {mode:"transport",run_id:runA,expected_hash:hashes.expected_hash}:null);
  const report = useQuery<WeatherResult>(request, "run-result", single && weather ? { mode: "bsm1_weather", run_id: runA, expected_hash: hashes.expected_hash } : null, { allPages: true });
  const [mode, setMode] = useState("layer");
  const modeId = useId();
  const [picked, pick] = useState("dry");
  const dist = useQuery<{ cases: Ammonia[] }>(request, "run-weather", weatherRuns ? { mode, chart: "ammonia" } : null);
  return (
    <div className={css.pane}>
      {!single && <p className={css.note}>参考核验针对单个运行。关闭对照后查看运行 A 的核验。</p>}
      {replay.error && <p role="alert">{replay.error}</p>}
      {replay.value?.rows.map(r=><p key="transport">输运重放{r.passed ? "通过" : "未通过"} · {r.points} 个保存点 · {r.flux_values} 项通量
        {Object.entries(r.mixing_residuals ?? {}).map(([k,v])=><React.Fragment key={k}><br/>{k} · 边界最大偏差 {fmt(v.boundary)} {v.unit} · 混合速率最大偏差 {fmt(v.rate_per_h)} {v.unit}/h</React.Fragment>)}
      </p>)}
      {bench.error && <p role="alert" className={css.error}>{bench.error}</p>}
      {report.error && <p role="alert" className={css.error}>{report.error}</p>}
      {single && steady && (bench.value ? <Bsm1Report result={bench.value} /> : !bench.error && <p role="status" className={css.note}>核对参考值…</p>)}
      {single && weather && (report.value ? <Bsm1WeatherReport result={report.value} /> : !report.error && <p role="status" className={css.note}>正在核对 1345 个保存点…</p>)}
      {weatherRuns && (
        <section className={css.section} aria-label="三天气出水氨氮分布">
          <h4>
            <span>三天气 · 出水氨氮</span>
            <SegmentedControl id={modeId} label="参考计算模式" value={mode} onChange={setMode}
              options={[{ value: "layer", label: "分层模式" }, { value: "ratio", label: "比例模式" }]} />
          </h4>
          {dist.error ? (
            <p role="alert" className={css.error}>{dist.error}</p>
          ) : !dist.value ? (
            <p role="status" className={css.note}>读取参考轨迹…</p>
          ) : (
            <>
              <Boxes
                unit="mg N/L"
                selected={picked}
                choose={pick}
                rows={dist.value.cases.map((c) => ({ key: c.source.weather, name: weatherLabel[c.source.weather] ?? c.source.weather, five: c.five }))}
              />
              <table className={css.table}>
                <thead>
                  <tr>
                    <th>天气</th>
                    <th>中位数</th>
                    <th>流量加权均值</th>
                  </tr>
                </thead>
                <tbody>
                  {dist.value.cases.map((c) => (
                    <tr key={c.source.weather} data-selected={c.source.weather === picked || undefined}>
                      <th>{weatherLabel[c.source.weather] ?? c.source.weather}</th>
                      <td>{c.five ? fmt(c.five[2], 4) : "样本不足"}</td>
                      <td>{fmt(c.weighted, 4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className={css.note}>二沉池出水 S_NH，第 7 至 14 天，每 15 分钟一点；单位 mg N/L。箱体为四分位，须为最小与最大值。</p>
            </>
          )}
        </section>
      )}
    </div>
  );
}

type RowsPage = { rows: CurveRow[]; total_rows: number; page_start: number; returned_rows: number; truncated: boolean; next_cursor?: string; selection: { unit: string } };
function DataTab(p: Props & { metric: string }) {
  const { request, focus, frame, runA, runB, hashes, component, win } = p;
  const object_id = focus.type === "node" ? focus.node.id : focus.edge.id;
  const base = query({ run_id: runA, compare_run_id: runB, metric: p.metric, component, object_id, from_h: win?.[0], to_h: win?.[1], ...hashes });
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const anchor = frame.frame.index;
  const table = useQuery<RowsPage>(request, "run-result", query({ ...base, mode: "rows", limit: 8, anchor_index: pages.length === 1 ? anchor : undefined, cursor: pages[pages.length - 1] }), { keep: true });
  const v = table.value;
  const b = !!runB;
  const inWindow = !win || (frame.frame.time_h >= win[0] - 1e-9 && frame.frame.time_h <= win[1] + 1e-9);
  return (
    <div className={css.pane}>
      {table.error && <p role="alert" className={css.error}>{table.error}</p>}
      {v && (
        <>
          <div className={css.scroll}>
            <table className={css.table}>
              <caption>
                {v.total_rows} 个保存点 · {v.selection.unit}
              </caption>
              <thead>
                <tr>
                  {["点位", "时间 h", "A", ...(b ? ["B", "B−A"] : [])].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.index} data-selected={r.index === frame.frame.index || undefined}>
                    <td>
                      <button type="button" className={css.link} aria-label={"跳到保存点 " + r.index} onClick={() => p.setIndex(r.index)}>
                        #{r.index}
                      </button>
                    </td>
                    <td>{fmt(r.time_h, 6)}</td>
                    <td>{fmt(r.a, 6)}</td>
                    {b && (
                      <>
                        <td>{fmt(r.b, 6)}</td>
                        <td>{fmt(r.delta, 6)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={css.pages}>
            <button type="button" disabled={pages.length === 1} onClick={() => setPages(pages.slice(0, -1))}>
              上一页
            </button>
            <small>
              {v.page_start + 1}–{v.page_start + v.returned_rows} / {v.total_rows}
            </small>
            <button type="button" disabled={!v.truncated} onClick={() => setPages([...pages, v.next_cursor ?? null])}>
              下一页
            </button>
          </div>
        </>
      )}
      {inWindow ? (
        <RawPoint key={JSON.stringify([base, frame.frame.index])} data={{ request, base, index: frame.frame.index }} />
      ) : (
        <p className={css.note}>当前保存点在时间窗之外。</p>
      )}
      {b && <Diff key={runA + runB} base={base} request={request} />}
    </div>
  );
}

/** Runs B–F with the saved point of each aligned with A's on the canvas frame. */
function comparands(p: Props): Comparand[] {
  const f = p.frame.frame;
  if (p.groups.length > 1)
    return p.groups.map((g, k) => {
      const at = f.groups?.[k];
      return { letter: g.letter, run_id: g.run_id, index: at?.status === "ok" ? (at as { index: number }).index : null, reason: at?.status };
    });
  return p.runB ? [{ letter: "B", run_id: p.runB, index: f.b_index ?? null }] : [];
}

export default function ResultCard(p: Props) {
  const { focus, graph, family, runRevision } = p;
  const node = focus.type === "node" ? focus.node : null;
  const internal = !!node && ["tank", "asm1", "udm"].includes(node.type);
  const layered = !!node && layersOf(graph).some((n) => n.id === node.id);
  const bsm1 = family === "bsm1_open_steady" || !!weatherOf(family) || !!p.sources[0]?.weather_evaluation;
  const transportOnly = !!p.sources[0]?.transport_audit && !p.sources[0]?.steady_evaluation && !p.sources[0]?.weather_evaluation;
  const verify = transportOnly || (!!node && node.type === "output" && (bsm1 || p.weatherRuns || !!p.sources[0]?.steady_evaluation));
  const [chosen, setMetric] = useState(focus.metric ?? "node");
  const intensive = p.frame.frame.quantity_class==="intensive";
  const metric = chosen==="load" && intensive ? "effluent" : chosen;
  const multi = p.groups.length > 1;
  const tabs = [
    { value: "curve" as Tab, label: focus.type === "edge" ? "流量" : "曲线" },
    ...(node && !intensive ? [{ value: "engineering" as Tab, label: "工程读数" }] : []),
    ...(!p.runB && !p.groups.length && focus.type!=="transfer" ? [{value:"statistics" as Tab,label:"时间窗统计"}] : []),
    ...(internal && !intensive ? [{ value: "balance" as Tab, label: p.frame.frame.quantity_kind ? "库存账" : "质量账" }, { value: "fate" as Tab, label: "去向" }] : []),
    ...(node ? [{ value: "heat" as Tab, label: "热力" }] : []),
    ...(layered ? [{ value: "profile" as Tab, label: "剖面" }] : []),
    ...(verify ? [{ value: "verify" as Tab, label: "核验" }] : []),
    ...(focus.metric !== null ? [{ value: "data" as Tab, label: "数据" }] : []),
  ];
  const [tab, setTab] = useResultDraft<Tab>("tab:" + p.runA, "curve");
  const [wide, setWide] = useState(false);
  const current = tabs.some((t) => t.value === tab) ? tab : "curve";
  const id = node?.id ?? (focus.type !== "node" ? focus.edge.id : "");
  const stale = runRevision.a !== undefined && runRevision.changed;
  const items = tabs.map((t) => ({ ...t, id: "aw-result-tab-" + t.value, panelId: "aw-result-panel" })) as [
    { value: Tab; label: string; id: string; panelId: string },
    ...{ value: Tab; label: string; id: string; panelId: string }[],
  ];
  return (
    <aside
      data-dsh-control
      className={clsx(glass.sheet, css.card, wide && css.wide)}
      aria-label={"结果 · " + focus.label}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || (e.target as HTMLElement).closest("input, select")) return;
        if (wide) setWide(false);
        else p.onClose();
      }}
    >
      <header className={css.head}>
        <div className={css.title}>
          <strong>{focus.label}</strong>
          <small>
            {focus.kind !== focus.label && focus.kind + " · "}
            <code>{id}</code>
            {p.diffCount ? " · 输入差异 " + p.diffCount + " 项" : ""}
          </small>
        </div>
        <button type="button" className={css.close} aria-label={wide ? "还原结果卡片" : "放大结果卡片"} aria-pressed={wide} title={wide ? "还原（Esc）" : "放大"} onClick={() => setWide(!wide)}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={wide ? "M6.5 2.5v4h-4M9.5 13.5v-4h4M2.5 6.5L6.5 2.5M13.5 9.5l-4 4" : "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5l4.5-4.5"} />
          </svg>
        </button>
        <button type="button" className={css.close} aria-label="关闭结果卡片" onClick={p.onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      {tabs.length > 1 && (
        <div className={css.tabs} data-dsh-control>
          <OverflowTabs<Tab> label="结果内容" value={current} onChange={setTab} items={items} all={wide} />
        </div>
      )}
      <div className={css.body} id="aw-result-panel" role="tabpanel" aria-labelledby={"aw-result-tab-" + current}>
        {current === "curve" &&
          (multi ? (
            focus.type === "edge" ? <GroupEdgeTab {...p} focus={focus} /> : <GroupCurveTab {...p} metric={metric} setMetric={setMetric} />
          ) : focus.type === "edge" ? (
            <EdgeTab {...p} focus={focus} />
          ) : (
            <CurveTab {...p} metric={metric} setMetric={setMetric} />
          ))}
        {current === "statistics" && <WindowStatistics key={JSON.stringify([p.runA,p.component,p.win])} {...p}/>}
        {current === "engineering" && node && <EngineeringReadout key={node.id + p.runA} {...p} components={p.materials} node={node} />}
        {current === "balance" && node && <BalanceTab {...p} focus={focus as Extract<Focus, { type: "node" }>} />}
        {current === "fate" && node && (
          <FateTab request={p.request} runA={p.runA} index={p.frame.frame.index} time_h={p.frame.frame.time_h} win={p.win} component={p.component}
            node={{ id: node.id, label: focus.label }} zones={p.graph.ui_state?.zones} composites={p.graph.ui_state?.composites} compare={comparands(p)} />
        )}
        {current === "heat" && node && (
          <HeatTab request={p.request} runA={p.runA} graph={graph} frame={p.frame} component={p.component} components={p.components}
            expected_hash={p.hashes.expected_hash} compare={comparands(p)}
            compare_hashes={p.hashes.compare_hashes ?? (p.hashes.compare_hash ? [p.hashes.compare_hash] : undefined)} win={p.win} current={node.id} select={p.select} setIndex={p.setIndex} setComponent={p.setComponent} />
        )}
        {current === "profile" && node && <ProfileTab {...p} focus={focus as Extract<Focus, { type: "node" }>} />}
        {current === "verify" && <VerifyTab {...p} />}
        {current === "data" && (multi ? <GroupDataTab {...p} metric={metric} /> : <DataTab {...p} metric={metric} />)}
        {stale && (
          <p className={css.note}>
            运行 A 基于修订 {runRevision.a}，画布为当前修订 {runRevision.model}；只在两者都有的节点上显示数值。
          </p>
        )}
      </div>
    </aside>
  );
}
