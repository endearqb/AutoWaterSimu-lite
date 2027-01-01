// The result card when A is read against two or more comparison runs (B–F): one reading row per
// group at the current saved point of A, one line per group in the chart, and a raw-point table
// with each group's own saved point. Every value comes from a group query of run-result.
import React, { useState } from "react";
import clsx from "clsx";
import { Chart, type Series } from "./ResultChart";
import { Diff, RawPoint } from "./ResultPanel";
import type { Props, Focus } from "./ResultCard";
import { cellValue, query, useQuery, type Cell, type Comparison, type Frame, type Group, type GroupCurve, type GroupRow, type Letter } from "./resultData";
import { finite, fmt, hours, logSpan, signed } from "./resultFormat";
import groupCss from "./groups.module.css";
import card from "./ResultCard.module.css";
import css from "./ResultGroups.module.css";
import { useWords } from "./vocabulary";

const Tag = ({ letter }: { letter: Letter }) => (
  <span className={clsx(groupCss.tag, groupCss[letter])} aria-hidden="true">
    {letter}
  </span>
);

/** Why a group has no value here, in the words of the reading row. */
function absent(cell: Cell, c: Comparison | undefined) {
  if (c && c.status !== "ok") return { warn: true, text: (c.status === "unavailable" ? "无法读取：" : "不可比：") + (c.reason ?? c.code ?? "") };
  if (cell && "status" in cell)
    return {
      warn: false,
      text: cell.status === "ended" ? "止于 " + hours(c?.end_h) : cell.status === "not_started" ? "始于 " + hours(c?.start_h) : "此刻无保存点",
    };
  return null;
}

/**
 * One row per group at one saved point of A: value, difference to A and its percentage. Groups
 * that have ended, not started or cannot be compared say so in place of their numbers.
 */
export function Readings({
  head,
  unit,
  index,
  runA,
  a,
  groups,
  cells,
  comparisons,
  revisions,
  hl,
  setHl,
}: {
  head: string;
  unit: string;
  index: number;
  runA: string;
  a: number | null;
  groups: Group[];
  cells: Cell[];
  comparisons?: Comparison[];
  revisions: Record<string, number | undefined>;
  hl?: Letter | null;
  setHl?: (l: Letter | null) => void;
}) {
  const rev = (id: string) => (revisions[id] === undefined ? id.slice(0, 8) : "r" + revisions[id]);
  const hover = (l: Letter) => ({ onMouseEnter: () => setHl?.(l), onMouseLeave: () => setHl?.(null), "data-hl": hl === l || undefined });
  return (
    <table className={css.readings}>
      <thead>
        <tr>
          <th scope="col">{head}</th>
          <th scope="col">{unit}</th>
          <th scope="col">X − A</th>
          <th scope="col">变化</th>
        </tr>
      </thead>
      <tbody>
        <tr {...hover("A")}>
          <th scope="row">
            <span className={css.run}>
              <Tag letter="A" />
              <span>{rev(runA)}</span>
            </span>
          </th>
          <td>{fmt(a)}</td>
          <td />
          <td />
        </tr>
        {groups.map((g, k) => {
          const cell = cells[k] ?? null,
            c = comparisons?.[k];
          const gone = absent(cell, c);
          const ok = cell && "value" in cell ? cell : null;
          const d = ok?.delta ?? null;
          return (
            <tr key={g.letter} {...hover(g.letter)}>
              <th scope="row">
                <span className={css.run}>
                  <Tag letter={g.letter} />
                  <span>{rev(g.run_id)}</span>
                  {ok && ok.index !== index && <small className={css.tm}>#{ok.index}</small>}
                </span>
              </th>
              {gone ? (
                <td colSpan={3} className={clsx(css.state, gone.warn && css.warn)}>
                  {gone.text}
                </td>
              ) : ok ? (
                <>
                  <td>{fmt(ok.value)}</td>
                  <td>{d === null ? "—" : (d > 0 ? "▲ " : d < 0 ? "▼ " : "") + fmt(Math.abs(d), 3)}</td>
                  <td>{finite(ok.percent) ? signed(ok.percent, 2) + "%" : ok.percent_reason === "ZERO_BASELINE" ? "基准为零" : "—"}</td>
                </>
              ) : (
                <td colSpan={3} className={css.state}>
                  —
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Cells of the canvas frame for one object: each group's value at its own aligned point. */
export function frameCells(frame: Frame, kind: string, id: string): { a: number | null; cells: Cell[] } {
  const row = frame.rows.find((r) => r.kind === kind && r.id === id);
  const a = row?.a ?? null;
  return {
    a,
    cells: (frame.frame.groups ?? []).map((g, k) => {
      if (g.status !== "ok") return g.status === "ended" || g.status === "not_started" || g.status === "no_point" ? { status: g.status } : null;
      const v = row?.groups?.[k] ?? null;
      const delta = finite(v) && finite(a) ? v - a : null;
      const affine = kind === "node" && frame.frame.unit === "°C";
      const percent = !affine && delta !== null && a !== 0 ? (delta / (a as number)) * 100 : null;
      return { index: (g as { index: number }).index, value: v, delta, percent,
        ...(delta !== null && percent === null && { percent_reason: affine ? "AFFINE_UNIT" : "ZERO_BASELINE" }) };
    }),
  };
}

type Scale = "auto" | "linear" | "log";
export function GroupCurveTab(p: Props & { metric: string; setMetric: (m: string) => void }) {
  const words = useWords();
  const { request, focus, frame, runA, hashes, component, win, groups } = p;
  const object_id = focus.type === "node" ? focus.node.id : focus.edge.id;
  const base = query({ run_id: runA, metric: p.metric, component, object_id, ...hashes });
  const curve = useQuery<GroupCurve>(request, "run-result", { ...query({ ...base, from_h: win?.[0], to_h: win?.[1] }), mode: "curve" }, { allPages: true, keep: true });
  const inFrame = p.metric === "effluent";
  const point = useQuery<GroupCurve>(request, "run-result", inFrame ? null : { ...base, mode: "point", index: frame.frame.index });
  const [scale, setScale] = useState<Scale>("auto");
  const [hl, setHl] = useState<Letter | null>(null);
  const unit = curve.value?.selection.unit ?? point.value?.selection.unit ?? (focus.type === "transfer" ? frame.frame.transfer_unit : frame.frame.unit);
  const allowed = focus.type === "transfer" ? Object.keys(p.graph.metadata?.transfer_groups?.[focus.edge.data?.group ?? ""]?.flux_g_h ?? {}) : p.components;
  const outlet = focus.type === "node" && p.metric !== "node";
  const comparisons = (inFrame ? frame.comparisons : point.value?.comparisons) ?? curve.value?.comparisons;
  const rows: GroupRow[] = curve.value?.rows ?? [];
  const ok = groups.map((_, k) => comparisons?.[k]?.status === "ok");
  const series: Series[] = [
    { key: "A", name: "A", group: "A", points: rows.map((r) => ({ t: r.time_h, v: r.a })) },
    ...groups.flatMap((g, k) => (ok[k] ? [{ key: g.letter, name: g.letter, group: g.letter, points: rows.map((r) => ({ t: r.time_h, v: cellValue(r.groups[k]) })) }] : [])),
  ];
  const values = series.flatMap((s) => s.points.map((x) => x.v)).filter(finite);
  const canLog = values.length > 0 && values.every((v) => v > 0);
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const log = canLog && (scale === "log" || (scale === "auto" && hi / lo > logSpan));
  const valuesAtFrame = inFrame ? frameCells(frame, "node", object_id) : undefined;
  const r = valuesAtFrame ? {index:frame.frame.index, time_h:frame.frame.time_h, a:valuesAtFrame.a, groups:valuesAtFrame.cells} : point.value?.rows[0];
  return (
    <div className={card.pane}>
      <div className={css.controls}>
        {outlet && frame.frame.quantity_class!=="intensive" && (
          <div className={card.switch} role="group" aria-label={words.effluent + "指标"}>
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
        <div className={card.switch} role="group" aria-label="纵轴">
          <button type="button" aria-pressed={!log} onClick={() => setScale("linear")}>
            线性
          </button>
          <button type="button" aria-pressed={log} disabled={!canLog} title={canLog ? undefined : "含零或负值，不能用对数"} onClick={() => setScale("log")}>
            对数
          </button>
        </div>
      </div>
      {focus.type === "transfer" && !allowed.includes(component) ? (
        <p className={card.note}>此传质组不含 {component}。</p>
      ) : (
        <>
          {point.error ? (
            <p role="alert" className={card.error}>{point.error}</p>
          ) : r ? (
            <Readings
              head={hours(r.time_h) + " · #" + r.index}
              unit={unit}
              index={r.index}
              runA={runA}
              a={r.a}
              groups={groups}
              cells={r.groups}
              comparisons={comparisons}
              revisions={p.revisions}
              hl={hl}
              setHl={setHl}
            />
          ) : (
            <p role="status" className={card.note}>读取各组读数…</p>
          )}
          {curve.error ? (
            <p role="alert" className={card.error}>{curve.error}</p>
          ) : curve.value ? (
            <Chart
              series={series}
              now={frame.frame.time_h}
              unit={unit}
              label={component + " · " + unit + (log ? " · 对数" : "")}
              describe={focus.label + " " + component + " 曲线，" + series.map((s) => s.name).join("、") + " 组"}
              log={log}
              focus={hl}
              onPick={(t) => {
                const near = rows.reduce((x, y) => (Math.abs(y.time_h - t) < Math.abs(x.time_h - t) ? y : x));
                p.setIndex(near.index);
              }}
              onWindow={p.setWin}
              onStep={p.step}
            />
          ) : (
            <p role="status" className={card.note}>读取曲线…</p>
          )}
          {win && (
            <p className={card.note}>
              时间窗 {hours(win[0])} – {hours(win[1])} ·{" "}
              <button type="button" className={card.link} onClick={() => p.setWin(null)}>
                全部时间
              </button>
            </p>
          )}
        </>
      )}
      <div className={card.chips} role="group" aria-label="组分">
        {p.components.map((c) => (
          <button key={c} type="button" aria-pressed={c === component} disabled={!allowed.includes(c)} onClick={() => p.setComponent(c)}>
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}

export function GroupEdgeTab(p: Props & { focus: Extract<Focus, { type: "edge" }> }) {
  const { frame, focus, graph, select, groups } = p;
  const { a, cells } = frameCells(frame, "edge", focus.edge.id);
  const name = (id: string) => String(graph.nodes.find((n) => n.id === id)?.data.label ?? id);
  return (
    <div className={card.pane}>
      <Readings
        head={hours(frame.frame.time_h) + " · #" + frame.frame.index}
        unit="m³/h"
        index={frame.frame.index}
        runA={p.runA}
        a={a}
        groups={groups}
        cells={cells}
        comparisons={frame.comparisons}
        revisions={p.revisions}
      />
      <div className={card.ends}>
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

type RowsPage = GroupCurve & { total_rows: number; page_start: number; returned_rows: number; truncated: boolean; next_cursor?: string };
const short: Record<string, string> = { ended: "已止", not_started: "未始", no_point: "无点" };
export function GroupDataTab(p: Props & { metric: string }) {
  const { request, focus, frame, runA, hashes, component, win, groups, sources } = p;
  const object_id = focus.type === "node" ? focus.node.id : focus.edge.id;
  const base = query({ run_id: runA, metric: p.metric, component, object_id, from_h: win?.[0], to_h: win?.[1], ...hashes });
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [copied, setCopied] = useState(false);
  const anchor = frame.frame.index;
  const table = useQuery<RowsPage>(request, "run-result", query({ ...base, mode: "rows", limit: 8, anchor_index: pages.length === 1 ? anchor : undefined, cursor: pages[pages.length - 1] }), { keep: true });
  const point = useQuery<GroupCurve>(request, "run-result", query({ ...base, from_h: undefined, to_h: undefined, mode: "point", index: anchor }), { keep: true });
  const v = table.value;
  const here = point.value?.rows[0];
  const inWindow = !win || (frame.frame.time_h >= win[0] - 1e-9 && frame.frame.time_h <= win[1] + 1e-9);
  // Evidence reads one run at a time; A's operands stand for the raw point, each group lists its own.
  const evidence = query({ run_id: runA, metric: p.metric, component, object_id, expected_hash: hashes.expected_hash });
  const cite = () => {
    const ref = query({
      mode: "point",
      run_id: runA,
      expected_hash: hashes.expected_hash,
      compare_run_ids: groups.map((g) => g.run_id),
      compare_hashes: hashes.compare_hashes,
      metric: p.metric,
      component,
      object_id,
      index: anchor,
    });
    void navigator.clipboard?.writeText(JSON.stringify(ref)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <div className={card.pane}>
      {table.error && <p role="alert" className={card.error}>{table.error}</p>}
      {v && (
        <>
          <div className={clsx(card.scroll, css.wide)}>
            <table className={card.table}>
              <caption>
                {v.total_rows} 个保存点 · {v.selection.unit}
              </caption>
              <thead>
                <tr>
                  <th scope="col">点位</th>
                  <th scope="col">时间 h</th>
                  <th scope="col">A</th>
                  {groups.map((g) => (
                    <React.Fragment key={g.letter}>
                      <th scope="col">{g.letter}</th>
                      <th scope="col">{g.letter}−A</th>
                    </React.Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.index} data-selected={r.index === anchor || undefined}>
                    <td>
                      <button type="button" className={card.link} aria-label={"跳到保存点 " + r.index} onClick={() => p.setIndex(r.index)}>
                        #{r.index}
                      </button>
                    </td>
                    <td>{fmt(r.time_h, 6)}</td>
                    <td>{fmt(r.a, 6)}</td>
                    {r.groups.map((c, k) =>
                      c && "value" in c ? (
                        <React.Fragment key={k}>
                          <td>{fmt(c.value, 6)}</td>
                          <td>{fmt(c.delta, 6)}</td>
                        </React.Fragment>
                      ) : (
                        <td key={k} colSpan={2} className={css.state}>
                          {c ? short[c.status] : "—"}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={card.pages}>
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
      <section className={css.points} aria-label={"各组保存点 · A #" + anchor}>
        <ul>
          {[{ letter: "A" as Letter, run_id: runA }, ...groups].map((g, k) => {
            const src = sources[k];
            const c = k ? here?.groups[k - 1] : null;
            const j = k ? (c && "value" in c ? c.index : null) : anchor;
            return (
              <li key={g.letter}>
                <Tag letter={g.letter} />
                <code>{g.run_id.slice(0, 8)}</code>
                <span>{j === null ? (c && "status" in c ? short[c.status] : "—") : "/timestamps/" + j}</span>
                <code className={css.sha} title={src?.sha256 ?? src?.unavailable}>
                  {src?.sha256 ? src.sha256.replace(/^sha256:/, "").slice(0, 12) : (src?.unavailable ?? "—")}
                </code>
              </li>
            );
          })}
        </ul>
        <button type="button" className={card.link} onClick={cite}>
          {copied ? "已复制" : "复制引用"}
        </button>
      </section>
      {inWindow ? (
        <RawPoint key={JSON.stringify([evidence, anchor])} data={{ request, base: evidence, index: anchor }} />
      ) : (
        <p className={card.note}>当前保存点在时间窗之外。</p>
      )}
      <Diff key={runA + groups.map((g) => g.run_id).join()} base={base} request={request} letterOf={(id) => groups.find((g) => g.run_id === id)?.letter} />
    </div>
  );
}
