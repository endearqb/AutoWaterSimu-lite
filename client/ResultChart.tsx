// The result charts: one value axis on round ticks, hairline grid, 2 px series lines, a crosshair
// readout with values first, and a legend only when two or more series share the plot. Run A uses
// the host business colour and run B the comparison colour (dashed), so they also differ without
// colour. Text is never drawn in a series colour.
import React, { useRef, useState } from "react";
import clsx from "clsx";
import { clamp, finite, fmt, hourTicks, hours, signed, tickLabel, useWidth, valueTicks } from "./resultFormat";
import type { Letter } from "./resultData";
import groupCss from "./groups.module.css";
import css from "./ResultChart.module.css";

export type Point = { t: number; v: number | null; gap?: boolean };
/** A pair query draws tones a and b; a group query names each line by its letter instead. */
export type Series = { key: string; name: string; tone?: "a" | "b"; group?: Letter; points: Point[] };
export type Band = { name: string; points: { t: number; lo: number; hi: number }[] };

function path(points: Point[], x: (t: number) => number, y: (v: number) => number) {
  let d = "",
    open = false;
  for (const p of points) {
    if (!finite(p.v)) {
      open = false;
      continue;
    }
    d += (open && !p.gap ? "L" : "M") + x(p.t).toFixed(1) + " " + y(p.v).toFixed(1);
    open = true;
  }
  return d;
}
function ribbon(hi: { t: number; v: number }[], lo: { t: number; v: number }[], x: (t: number) => number, y: (v: number) => number) {
  if (!hi.length) return "";
  let d = "";
  hi.forEach((p, i) => (d += (i ? "L" : "M") + x(p.t).toFixed(1) + " " + y(p.v).toFixed(1)));
  for (let i = lo.length - 1; i >= 0; i--) d += "L" + x(lo[i].t).toFixed(1) + " " + y(lo[i].v).toFixed(1);
  return d + "Z";
}
const nearest = (points: { t: number }[], t: number) => {
  let best = 0;
  for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i;
  return best;
};

export type TipRow = { name: string; tone?: "a" | "b" | "band"; group?: Letter; value: string };
/** Readout at the crosshair: the time first, then each series with its value leading. */
export function Tip({ x, width, title, rows }: { x: number; width: number; title: string; rows: TipRow[] }) {
  const flip = x + 168 > width;
  return (
    <div className={css.tip} style={{ left: flip ? x - 12 : x + 12, transform: flip ? "translateX(-100%)" : undefined }}>
      <small>{title}</small>
      {rows.map((r) => (
        <div key={r.name} className={css.tipRow}>
          <i className={clsx(css.key, r.tone && css[r.tone], r.group && groupCss[r.group])} data-g={r.group} />
          <b>{r.value}</b>
          <span>{r.name}</span>
        </div>
      ))}
    </div>
  );
}

export function Legend({ series, band }: { series: { name: string; tone?: "a" | "b" }[]; band?: string }) {
  return (
    <>
      {series.map((s) => (
        <span key={s.name} className={css.legendItem}>
          <i className={clsx(css.key, s.tone && css[s.tone])} />
          {s.name}
        </span>
      ))}
      {band && (
        <span className={css.legendItem}>
          <i className={clsx(css.key, css.band)} />
          {band}
        </span>
      )}
    </>
  );
}

/**
 * A time series plot. Hover reads values at the crosshair; click picks a saved point; drag selects
 * a time window and double-click returns to the whole run; arrow keys step the picked point.
 */
export function Chart({
  series,
  band,
  now,
  unit,
  label: caption,
  height = 176,
  zeroLine = false,
  describe,
  onPick,
  onWindow,
  onStep,
  log = false,
  focus = null,
}: {
  series: Series[];
  band?: Band;
  now?: number | null;
  unit: string;
  label?: string;
  height?: number;
  zeroLine?: boolean;
  describe: string;
  onPick?: (t: number) => void;
  onWindow?: (w: [number, number] | null) => void;
  onStep?: (delta: number) => void;
  /** Logarithmic value axis; values at or below zero are left out. */
  log?: boolean;
  /** Key of a series to bring forward; the others fade. */
  focus?: string | null;
}) {
  const box = useRef<HTMLElement>(null);
  const W = useWidth(box);
  const [fromZero, setFromZero] = useState(false);
  const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  if (log) series = series.map((s) => ({ ...s, points: s.points.map((p) => (finite(p.v) && p.v > 0 ? p : { ...p, v: null })) }));
  const all = series.flatMap((s) => s.points);
  const times = all.map((p) => p.t);
  if (!times.length) return null;
  const t0 = Math.min(...times),
    t1 = Math.max(...times);
  const values = all.map((p) => p.v).filter(finite);
  if (band) for (const p of band.points) values.push(p.lo, p.hi);
  if (!values.length) return <p className={css.note}>此窗口没有可绘制的数值。</p>;
  let lo = Math.min(...values),
    hi = Math.max(...values);
  if ((fromZero || zeroLine) && !log) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  const axis = log ? decades(lo, hi) : valueTicks(lo, hi, 4);
  const label = (v: number) => (log ? fmt(v, 3) : tickLabel(v, axis.step));
  const ends = series.some((s) => s.group);
  const L = 14 + 6.2 * Math.max(...axis.ticks.map((v) => label(v).length)),
    R = ends ? 22 : 10,
    T = 10,
    B = 24,
    H = height;
  const x = (t: number) => L + ((W - L - R) * (t - t0)) / (t1 - t0 || 1);
  const scale = (v: number) => (log ? Math.log10(v) : v);
  const y = (v: number) => T + ((H - T - B) * (scale(axis.hi) - scale(v))) / (scale(axis.hi) - scale(axis.lo) || 1);
  const at = (px: number) => t0 + clamp((px - L) / (W - L - R || 1), 0, 1) * (t1 - t0);
  const local = (e: React.PointerEvent) => e.clientX - (box.current?.getBoundingClientRect().left ?? 0);
  const xt = hourTicks(t0, t1, W - L - R);
  const [a, b] = series;
  const legend = series.length > 1 || !!band;
  const dragging = !!brush && Math.abs(brush.a - brush.b) > 6;
  const hi0 = hover === null ? null : nearest(a.points, hover);
  const shown = hover !== null ? a.points[hi0 ?? 0]?.t : now;
  const pair =
    b && series.length === 2 && !ends && b.points.length === a.points.length
      ? a.points.flatMap((p, i) => (finite(p.v) && finite(b.points[i].v) ? [{ t: p.t, a: p.v, b: b.points[i].v as number }] : []))
      : [];
  return (
    <figure className={css.chart} ref={box}>
      <figcaption>
        {legend && !ends && <Legend series={series} band={band?.name} />}
        <span className={css.unit}>{caption ?? unit}</span>
        {!zeroLine && !log && (
          <label className={css.zero}>
            <input type="checkbox" checked={fromZero} onChange={(e) => setFromZero(e.target.checked)} />从 0 起
          </label>
        )}
      </figcaption>
      <svg
        width={W}
        height={H}
        tabIndex={0}
        role="img"
        aria-label={describe + "，" + hours(t0) + " 至 " + hours(t1) + (onStep ? "。左右方向键移动保存点" : "")}
        onKeyDown={(e) => {
          const d = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number>)[e.key];
          if (d && onStep) {
            e.preventDefault();
            onStep(d * (e.shiftKey ? 10 : 1));
          }
        }}
        onPointerDown={(e) => {
          if (!onPick && !onWindow) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setBrush({ a: local(e), b: local(e) });
        }}
        onPointerMove={(e) => {
          if (brush) setBrush({ ...brush, b: local(e) });
          setHover(at(local(e)));
        }}
        onPointerLeave={() => setHover(null)}
        onPointerUp={(e) => {
          if (!brush) return;
          const p = at(Math.min(brush.a, brush.b)),
            q = at(Math.max(brush.a, brush.b));
          if (dragging && onWindow && q > p) onWindow([p, q]);
          else onPick?.(a.points[nearest(a.points, at(local(e)))].t);
          setBrush(null);
        }}
        onDoubleClick={() => onWindow?.(null)}
      >
        {axis.ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={zeroLine && Math.abs(v) < 1e-12 ? css.axis : css.grid} />
            <text x={L - 8} y={y(v) + 4} textAnchor="end">
              {label(v)}
            </text>
          </g>
        ))}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} className={css.axis} />
        {xt.map((t, i) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={H - B} y2={H - B + 4} className={css.axis} />
            <text x={x(t)} y={H - 6} textAnchor="middle">
              {i === xt.length - 1 ? fmt(t, 6) + " h" : fmt(t, 6)}
            </text>
          </g>
        ))}
        {band && (
          <path
            className={css.bandFill}
            d={ribbon(
              band.points.map((p) => ({ t: p.t, v: p.hi })),
              band.points.map((p) => ({ t: p.t, v: p.lo })),
              x,
              y,
            )}
          />
        )}
        {pair.length > 1 && (
          <path
            className={css.gap}
            d={ribbon(
              pair.map((p) => ({ t: p.t, v: p.a })),
              pair.map((p) => ({ t: p.t, v: p.b })),
              x,
              y,
            )}
          />
        )}
        {!b && !band && (() => {
          const run = a.points.filter((p) => finite(p.v)) as { t: number; v: number }[];
          const base = y(Math.max(axis.lo, Math.min(axis.hi, 0)));
          return run.length > 1 && !a.points.some((p) => p.gap || !finite(p.v)) ? (
            <path className={css.wash} d={path(a.points, x, y) + `L${x(run[run.length - 1].t)} ${base}L${x(run[0].t)} ${base}Z`} />
          ) : null;
        })()}
        {series.map((s) => (
          <path
            key={s.key}
            className={clsx(css.line, s.tone && css[s.tone], s.group && groupCss[s.group], focus && (focus === s.key ? css.hl : css.dim))}
            data-g={s.group}
            d={path(s.points, x, y)}
          />
        ))}
        {series.map((s) =>
          s.points.length === 1 && finite(s.points[0].v) ? (
            <circle key={s.key + "dot"} className={clsx(css.dot, s.tone && css[s.tone], s.group && groupCss[s.group])} data-g={s.group} cx={x(s.points[0].t)} cy={y(s.points[0].v)} r={4} />
          ) : null,
        )}
        {ends && <EndLabels series={series} x={x} y={y} right={W - R} t1={t1} focus={focus} />}
        {finite(now) && now >= t0 - 1e-9 && now <= t1 + 1e-9 && (
          <g className={css.now}>
            <line x1={x(now)} x2={x(now)} y1={T - 4} y2={H - B} />
            <path d={`M${x(now) - 5} ${T - 8}h10l-5 6z`} />
          </g>
        )}
        {hover !== null && !dragging && <line className={css.cross} x1={x(shown ?? hover)} x2={x(shown ?? hover)} y1={T} y2={H - B} />}
        {finite(shown) &&
          !dragging &&
          series.map((s) => {
            const p = s.points[nearest(s.points, shown)];
            return p && finite(p.v) && Math.abs(p.t - shown) < (t1 - t0) / 50 + 1e-9 ? (
              <circle key={s.key} className={clsx(css.dot, s.tone && css[s.tone], s.group && groupCss[s.group])} data-g={s.group} cx={x(p.t)} cy={y(p.v)} r={4} />
            ) : null;
          })}
        {dragging && brush && (
          <rect className={css.brush} x={Math.min(brush.a, brush.b)} y={T} width={Math.abs(brush.a - brush.b)} height={H - T - B} />
        )}
      </svg>
      {hover !== null && !dragging && finite(shown) && (
        <Tip
          x={x(shown)}
          width={W}
          title={hours(shown)}
          rows={[
            ...series.map((s) => ({ name: s.name, tone: s.tone, group: s.group, value: fmt(s.points[nearest(s.points, shown)]?.v) })),
            ...(b && !ends
              ? [{ name: "B−A", value: signed((b.points[nearest(b.points, shown)]?.v ?? NaN) - (a.points[nearest(a.points, shown)]?.v ?? NaN)) }]
              : []),
            ...(band
              ? (() => {
                  const p = band.points[nearest(band.points, shown)];
                  return p ? [{ name: band.name, tone: "band" as const, value: fmt(p.lo, 3) + " – " + fmt(p.hi, 3) }] : [];
                })()
              : []),
          ]}
        />
      )}
    </figure>
  );
}

/** Decade ticks for a logarithmic axis covering [lo, hi], lo > 0. */
function decades(lo: number, hi: number) {
  const d0 = Math.floor(Math.log10(lo) + 1e-9);
  let d1 = Math.ceil(Math.log10(hi) - 1e-9);
  if (d1 <= d0) d1 = d0 + 1;
  const ticks: number[] = [];
  for (let d = d0; d <= d1; d++) ticks.push(Number((10 ** d).toPrecision(6)));
  if (ticks.length > 6) for (let k = ticks.length - 2; k > 0; k -= 1) if (k % 2) ticks.splice(k, 1);
  return { ticks, step: 0, lo: 10 ** d0, hi: 10 ** d1 };
}

/**
 * The group letter at the end of each line. A line that stops before the window's end gets a cap
 * where its saved points stop; letters at the right edge are spread so they never overlap.
 */
function EndLabels({ series, x, y, right, t1, focus }: { series: Series[]; x: (t: number) => number; y: (v: number) => number; right: number; t1: number; focus: string | null }) {
  const marks = series.flatMap((s) => {
    const last = [...s.points].reverse().find((p) => finite(p.v));
    if (!last || !s.group) return [];
    const early = x(t1) - x(last.t) > 6;
    return [{ s, cx: x(last.t), cy: y(last.v as number), early, ty: y(last.v as number) }];
  });
  const edge = marks.filter((m) => !m.early).sort((p, q) => p.cy - q.cy);
  for (let k = 1; k < edge.length; k++) edge[k].ty = Math.max(edge[k].ty, edge[k - 1].ty + 11);
  return (
    <g className={css.ends} aria-hidden="true">
      {marks.map((m) => (
        <g key={m.s.key} className={clsx(m.s.group && groupCss[m.s.group], focus && focus !== m.s.key && css.dim)}>
          {m.early && <path className={css.cap} d={`M${m.cx} ${m.cy - 5}v10`} />}
          <text x={m.early ? m.cx + 4 : right + 4} y={(m.early ? m.cy - 6 : m.ty) + 4}>
            {m.s.group}
          </text>
        </g>
      ))}
    </g>
  );
}

/** A word-sized sparkline in the de-emphasis ink, the current point as a dot. */
export function Spark({ values, now, w = 48, h = 16 }: { values: (number | null)[]; now?: number; w?: number; h?: number }) {
  const ok = values.filter(finite);
  if (ok.length < 2) return <svg className={css.spark} width={w} height={h} aria-hidden="true" />;
  const lo = Math.min(...ok),
    hi = Math.max(...ok);
  const x = (i: number) => 1 + ((w - 2) * i) / (values.length - 1 || 1);
  const y = (v: number) => h - 3 - ((h - 6) * (v - lo)) / (hi - lo || 1);
  const pts = values.map((v, i) => ({ t: i, v }));
  const k = now === undefined ? null : clamp(now, 0, values.length - 1);
  const kv = k === null ? null : values[k];
  return (
    <svg className={css.spark} width={w} height={h} aria-hidden="true">
      <path d={path(pts, x, y)} />
      {k !== null && finite(kv) && <circle cx={x(k)} cy={y(kv)} r={2.5} />}
    </svg>
  );
}

export type BarRow = { key: string; name: string; value: number; total?: boolean; onClick?: () => void };
/** Diverging bars from one zero line: positive to the right, negative to the left. */
export function Bars({ groups, unit, caption }: { groups: { name: string; rows: BarRow[] }[]; unit: string; caption: string }) {
  const max = Math.max(1e-12, ...groups.flatMap((g) => g.rows.map((r) => Math.abs(r.value))));
  return (
    <div className={css.bars}>
      <div className={css.barsHead}>
        <span>{caption}</span>
        <span>{unit}</span>
      </div>
      {groups.map((g) => (
        <div key={g.name} className={css.barGroup} role="group" aria-label={g.name}>
          {g.name && <small>{g.name}</small>}
          {g.rows.map((r) => {
            const Row = r.onClick ? "button" : "div";
            return (
              <Row key={r.key} className={clsx(css.barRow, r.total && css.total)} onClick={r.onClick} type={r.onClick ? "button" : undefined}>
                <span className={css.barName}>{r.name}</span>
                <span className={css.bar}>
                  <i
                    className={r.total ? css.sum : r.value < 0 ? css.neg : css.pos}
                    style={{ width: (Math.abs(r.value) / max) * 50 + "%", [r.value >= 0 ? "left" : "right"]: "50%" }}
                  />
                </span>
                <span className={css.barValue}>{signed(r.value, 4)}</span>
              </Row>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Five-number summaries on one shared axis, one row per case. */
export function Boxes({
  rows,
  unit,
  selected,
  choose,
}: {
  rows: { key: string; name: string; five: number[] | null }[];
  unit: string;
  selected?: string;
  choose?: (key: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const W = useWidth(box);
  const high = Math.max(1e-9, ...rows.map((r) => r.five?.[4] ?? 0));
  const axis = valueTicks(0, high, 4);
  const L = 44,
    R = 10,
    ROW = 26;
  const x = (v: number) => L + ((W - L - R) * v) / (axis.hi || 1);
  const H = rows.length * ROW + 20;
  return (
    <div className={css.boxes} ref={box}>
      <svg width={W} height={H} role="img" aria-label={"箱线图，" + unit}>
        {axis.ticks.map((v) => (
          <g key={v}>
            <line className={css.grid} x1={x(v)} x2={x(v)} y1={0} y2={H - 18} />
            <text x={x(v)} y={H - 4} textAnchor="middle">
              {tickLabel(v, axis.step)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const yc = i * ROW + ROW / 2,
            f = r.five;
          return (
            <g
              key={r.key}
              className={css.boxRow}
              data-selected={selected === r.key || undefined}
              role={choose ? "button" : undefined}
              tabIndex={choose ? 0 : undefined}
              aria-pressed={choose ? selected === r.key : undefined}
              aria-label={r.name + (f ? " 中位数 " + fmt(f[2]) + " " + unit : " 样本不足")}
              onClick={() => choose?.(r.key)}
              onKeyDown={(e) => {
                if (choose && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  choose(r.key);
                }
              }}
            >
              <rect x={0} y={yc - ROW / 2} width={W} height={ROW} className={css.hit} />
              <text x={0} y={yc + 4}>
                {r.name}
              </text>
              {f ? (
                <>
                  <path className={css.whisker} d={`M${x(f[0])} ${yc}H${x(f[4])}M${x(f[0])} ${yc - 5}v10M${x(f[4])} ${yc - 5}v10`} />
                  <rect className={css.quart} x={x(f[1])} y={yc - 7} width={Math.max(1, x(f[3]) - x(f[1]))} height={14} rx={2} />
                  <path className={css.median} d={`M${x(f[2])} ${yc - 8}v16`} />
                </>
              ) : (
                <text x={L} y={yc + 4}>
                  样本不足
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
