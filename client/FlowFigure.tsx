// The process Sankey drawn from flowLayout: every ribbon, gutter lane and recycle loop can be
// hovered or focused, and the caption reads it out with its share of all sources. A comparison
// run is drawn as dashed outlines on A's bars at A's scale; `peers` share one scale across panels.
import { useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { fmt, useWidth } from "./resultFormat";
import { flowLayout, NW, est, type FlowModel, type Layout } from "./flowSankey";
import css from "./FateTab.module.css";
import { useWords } from "./vocabulary";

const kindName = { boundary: "边界交换", gen: "反应生成", con: "反应消耗", store: "", res: "" } as const;
function clip(s: string, px: number) {
  if (est(s) <= px) return s;
  let out = "";
  for (const ch of s) {
    if (est(out + ch + "…") > px) break;
    out += ch;
  }
  return out + "…";
}

/** The label, value and note of one drawn element, by its key. */
function describe(model: FlowModel, L: Layout, key: string, value: (v: number) => string, recycle: string): [string, number, string?] | null {
  const G = model.groups;
  if (key.startsWith("ax:")) {
    const e = model.edges.find((x) => "ax:" + x.key === key);
    return e ? [G.get(e.a)!.label + " → " + G.get(e.b)!.label, e.v, e.v < e.orig ? "净流，" + recycle + "抵消 " + value(e.orig - e.v) : undefined] : null;
  }
  if (key.startsWith("lp:")) {
    const e = model.edges.find((x) => "lp:" + x.key === key);
    if (!e) return null;
    const title = recycle + " " + G.get(e.a)!.label + " → " + G.get(e.b)!.label;
    return e.v > 0
      ? [title, e.v, e.v < e.orig ? "净" + recycle + "，原 " + value(e.orig) + "，与正向流抵消 " + value(e.orig - e.v) : undefined]
      : [title, e.orig, "已与正向流全部抵消"];
  }
  if (key.startsWith("s:")) {
    const [id, g] = key.slice(2).split("|");
    const T = [...model.src, ...model.snk].find((t) => t.id === id);
    const v = T?.items.get(g);
    return T && v ? [(kindName[T.kind] ? kindName[T.kind] + " · " : "") + T.label + " · " + G.get(g)!.label, v] : null;
  }
  const bar = L.bars.find((b) => b.key === key);
  return bar ? [bar.label, bar.v] : null;
}

type Props = {
  model: FlowModel;
  view: { div: number; unit: string };
  zones: Map<string, { label: string; color: string }>;
  title: string;
  ghost?: { letter: string; model: FlowModel };
  peers?: FlowModel[];
};
const none: FlowModel[] = [];
export function FlowFigure({ model, view, zones, title, ghost, peers = none }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 340);
  const value = (v: number) => fmt(v / view.div, 4);
  const words = useWords();
  const { L, LG } = useMemo(() => {
    const large = width > 600;
    // Labels carry "A → B" in an overlay; reserve room for both numbers.
    const text = ghost ? (v: number) => value(v) + " → " + value(v) : value;
    const others = [...peers, ...(ghost ? [ghost.model] : [])];
    const k = others.length ? Math.min(...[model, ...others].map((m) => flowLayout(m, width, large, text).k)) : undefined;
    return { L: flowLayout(model, width, large, text, k), LG: ghost ? flowLayout(ghost.model, width, large, text, k) : null };
  }, [model, ghost, peers, width, view.div]);
  const [active, setActive] = useState<string | null>(null);
  const name = (key: string) => describe(model, L, key, value, words.recycle);
  // A term B has and A lacks reads 0 in B; one A lacks is listed in the table view.
  const other = (key: string) => (ghost && LG ? (describe(ghost.model, LG, key, value, words.recycle)?.[1] ?? 0) : null);
  const shown = active ? name(active) : null;
  const shownB = active ? other(active) : null;
  // A recycle often carries several times what enters the plant; say so in words.
  const ratio = (v: number) => {
    const r = v / (model.total || 1);
    return r >= 1 ? "来源的 " + fmt(r, 2) + " 倍" : "占来源 " + fmt(100 * r, 2) + "%";
  };
  const share = (v: number) => (model.total > 0 ? fmt((100 * v) / model.total, 3) + "%" : "—");
  const focusable = (key: string, label: [string, number, string?] | null) => ({
    tabIndex: 0,
    "aria-label": label
      ? label[0] + " " + value(label[1]) + " " + view.unit + "，占来源 " + share(label[1]) + (ghost ? "，" + ghost.letter + " " + value(other(key) ?? 0) : "")
      : undefined,
    onMouseEnter: () => setActive(key),
    onFocus: () => setActive(key),
    onBlur: () => setActive(null),
  });
  const dim = (key: string) => active !== null && active !== key && !(active.startsWith("t:") && key.startsWith("s:" + active.slice(2) + "|")) && !(active.startsWith("g:") && relates(key, active.slice(2)));
  const relates = (key: string, g: string) =>
    (key.startsWith("ax:") && key.slice(3).split(">").includes(g)) || (key.startsWith("s:") && key.endsWith("|" + g));
  const side = (s: "left" | "right") => (s === "left" ? L.X(0) - 6 : L.X(L.nc - 1) + NW + 6);
  return (
    <figure className={clsx(css.figure, css.flow)} ref={box}>
      <div className={css.scroll}>
        <svg width={L.W} height={L.H} role="group" aria-label={title + "，单位 " + view.unit} onMouseLeave={() => setActive(null)}>
          <defs>
            <marker id="aw-flow-arrow" viewBox="0 0 8 8" refX="4" refY="7" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path className={css.arrow} d="M0,0L8,0L4,8Z" transform="rotate(-90 4 4)" />
            </marker>
          </defs>
          {L.zones.map((z) => (
            <g key={"z" + z.id} className={css.zone} data-color={zones.get(z.id)?.color ?? "neutral"} aria-hidden="true">
              <rect x={z.x} y={z.y} width={z.w} height={z.h} rx={8} />
              <text x={z.x + 8} y={z.y + z.h - 7}>{clip(zones.get(z.id)?.label ?? z.id, z.w - 16)}</text>
            </g>
          ))}
          {L.loops.map((l) => (
            <g key={l.key} className={clsx(l.w ? css.recycle : css.loop, dim(l.key) && css.dimLoop)}>
              <path d={l.d} {...(l.w ? { strokeWidth: l.w } : { markerEnd: "url(#aw-flow-arrow)" })} {...focusable(l.key, name(l.key))} />
              <text x={l.x} y={l.y} textAnchor="middle" aria-hidden="true">
                <tspan className={css.name}>{words.recycle} </tspan>
                <tspan className={css.value}>{value(l.w ? l.e.v : l.e.orig)}</tspan>
                {!l.w && <tspan className={css.name}> · {ratio(l.e.orig)}</tspan>}
                {LG && <tspan className={css.ghostValue}> → {value(other(l.key) ?? 0)}</tspan>}
              </text>
            </g>
          ))}
          {[...L.ribbons, ...L.lanes].map((b) => (
            <path key={b.key} d={b.d} className={clsx(css.band, css[b.cat], dim(b.key) && css.dim)} {...focusable(b.key, name(b.key))} />
          ))}
          {L.bars.map((b) => (
            <rect key={b.key} x={b.x} y={b.y} width={NW} height={Math.max(b.h, 1)} className={clsx(css.bar, b.cat === "node" ? css.centre : css[b.cat])}
              onMouseEnter={() => setActive(b.key)} aria-hidden="true" />
          ))}
          {LG &&
            L.bars.map((b) => {
              const v = LG.bars.find((x) => x.key === b.key)?.v ?? 0;
              return v > 0 && <rect key={"ghost" + b.key} x={b.x - 1} y={b.y} width={NW + 2} height={Math.max(v * L.k, 1)} className={css.ghost} aria-hidden="true" />;
            })}
          {L.ribbons.map((b) => b.tip && (
            <text key={"v" + b.key} x={b.tip[0]} y={b.tip[1]} textAnchor="middle" className={clsx(css.label, css.value, css.onBand)} aria-hidden="true">
              {value(b.v)}
            </text>
          ))}
          {L.bars.map((b) =>
            b.side === "top" ? (
              <text key={"l" + b.key} x={b.x + NW + 3} y={b.y - 6} className={clsx(css.label, css.nodeName, active === b.key && css.on)} aria-hidden="true">
                <title>{b.label}</title>
                {clip(b.label, Math.max(48, L.gap + 20))}
              </text>
            ) : (
              <text key={"l" + b.key} x={side(b.side)} y={b.y + b.h / 2 + 4} textAnchor={b.side === "left" ? "end" : "start"} className={clsx(css.label, active === b.key && css.on)} aria-hidden="true">
                <title>{b.label}</title>
                <tspan className={css.name}>{clip(b.label, (b.side === "left" ? L.X(0) : L.W - side("right")) - est(value(b.v) + (LG ? " → " + value(other(b.key) ?? 0) : "")) - 16)} </tspan>
                <tspan className={css.value}>{value(b.v)}</tspan>
                {LG && <tspan className={css.ghostValue}> → {value(other(b.key) ?? 0)}</tspan>}
              </text>
            ),
          )}
        </svg>
      </div>
      <figcaption className={css.readout} aria-live="polite">
        {shown ? (
          <>
            <b>{shown[0]}</b> {value(shown[1])}
            {ghost && shownB !== null && <> → {ghost.letter} {value(shownB)}</>} {view.unit} · {share(shown[1])}
            {shown[2] ? " · " + shown[2] : ""}
          </>
        ) : (
          <>
            来源合计 <b>{value(model.total)}</b>
            {ghost && <> → {ghost.letter} {value(ghost.model.total)}</>} {view.unit}
          </>
        )}
      </figcaption>
    </figure>
  );
}
