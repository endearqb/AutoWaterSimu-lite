// The result canvas: the process graph read-only, each node showing its value at one saved point,
// band widths following the saved flows, a time bar along the bottom and a result card for the
// selected node or edge. Run A and up to five comparison runs B–F are chosen in the top-right
// capsule: with one comparison the canvas reads A → B, with more it reads A and the card compares.
import React, { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ReactFlowProvider, type Edge, type Node } from "@xyflow/react";
import { Button, Menu, type MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import FlowCanvas from "./upstream/FlowCanvas";
import { nodeTypes, type NodeReading } from "./ProcessNode";
import { useKinds, useWords } from "./vocabulary";
import LiquidGlassDefs from "./LiquidGlassDefs";
import { canvasEdges, canvasNodes, isTransfer, type Graph, type GraphEdge, type GraphNode } from "./canvasGraph";
import { useFlowLayout } from "./useFlowLayout";
import { readViewport, saveViewport } from "./viewportStorage";
import { ResultDrafts } from "./resultDrafts";
import ResultCard, { type Focus } from "./ResultCard";
import { cellValue, changedObjects, letters, query, useQuery, type CatalogRow, type Citation, type Curve, type CurveRow, type Frame, type Group, type GroupRow, type Letter, type Request, type Run, type Source } from "./resultData";
import { clamp, finite, fmt, hourTicks, hours, logSpan, signed, useWidth } from "./resultFormat";
import groupCss from "./groups.module.css";
import { weatherNames, weatherOf } from "../shared/bsm1-weather.js";
import { computeRevision, ownValue, zonesOf } from "../shared/document.js";
import ZoneLayer from "./ZoneLayer";
import glass from "./liquidGlass.module.css";
import css from "./ResultView.module.css";

type Model = {
  project_id: string;
  revision: number;
  compute_revision?: number;
  model_family: string;
  editor: Graph & { graph_id?: string; viewport?: { x: number; y: number; zoom: number } };
};

const runName = (r: Run | undefined, id: string) => {
  if (!r) return id.slice(0, 8);
  const w = weatherOf(r.benchmark);
  return (r.case_id ? r.case_id+" · " : "") + "r" + r.revision + " · " + new Date(r.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + (w ? " · " + weatherNames[w] : "");
};

type RunMenuPaging={footer:MenuEntry[];loadEarlier:()=>void};
function RunChip({ tone, runs, value, onChange, label, paging }: { paging: RunMenuPaging; tone: "a" | "b"; runs: Run[]; value: string; onChange: (id: string) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const items: MenuEntry[] = runs.map((r) => ({ id: r.run_id, label: runName(r, r.run_id) + " · " + r.run_id.slice(0, 8) }));
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      portal
      items={items}
      selectedId={value}
      footer={paging.footer}
      onSelect={(id) => {
        if (id==="earlier") return paging.loadEarlier();
        setOpen(false);
        onChange(id);
      }}
      anchor={
        <button type="button" className={css.runChip} aria-haspopup="menu" aria-expanded={open} aria-label={label + " " + runName(runs.find((r) => r.run_id === value), value)} onClick={() => setOpen((v) => !v)}>
          <i className={clsx(css.key, css[tone])} aria-hidden="true" />
          <b>{tone.toUpperCase()}</b>
          <span>{runName(runs.find((r) => r.run_id === value), value)}</span>
          <svg viewBox="0 0 16 16" aria-hidden="true" className={css.chevron}>
            <path d="M4 6l4 4 4-4" />
          </svg>
        </button>
      }
    />
  );
}

const maxGroups = letters.length;
/**
 * Comparison runs, several at once. A run keeps its letter while others are added or removed, and
 * a new one takes the first free letter. Six groups fill the canvas: the other runs then wait.
 */
function CompareMenu({ runs, a, groups, toggle, clear, paging }: { paging: RunMenuPaging; runs: Run[]; a: string; groups: Group[]; toggle: (id: string) => void; clear: () => void }) {
  const [open, setOpen] = useState(false);
  const chosen = new Map(groups.map((g) => [g.run_id, g.letter]));
  const full = groups.length >= maxGroups - 1;
  const items: MenuEntry[] = runs
    .filter((r) => r.run_id !== a)
    .map((r) => {
      const l = chosen.get(r.run_id);
      return {
        id: r.run_id,
        label: runName(r, r.run_id) + " · " + r.run_id.slice(0, 8),
        icon: l ? <span className={clsx(groupCss.tag, groupCss[l])}>{l}</span> : <span className={css.slot} />,
        disabled: full && !l,
      };
    });
  const footer: MenuEntry[] = [
    ...paging.footer,
    ...(full ? [{ type: "label" as const, id: "full", text: "已满 " + maxGroups + " 组 · 取消一组后可替换" }] : []),
    ...(groups.length ? [{ id: "only-a", label: "只看 A" }] : []),
  ];
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      portal
      items={items}
      footer={footer}
      selectedIds={[...chosen.keys()]}
      onSelect={(id) => {
        if (id==="earlier") return paging.loadEarlier();
        if (id !== "only-a") return toggle(id);
        clear();
        setOpen(false);
      }}
      anchor={
        <Button
          data-dsh-control
          variant={groups.length ? "primary" : "outline"}
          size="sm"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={runs.length < 2}
          title={runs.length < 2 ? "完成第二次运行后可对照" : undefined}
          onClick={() => setOpen((v) => !v)}
        >
          对照{groups.length > 1 ? " " + (groups.length + 1) + "/" + maxGroups : ""}
        </Button>
      }
    />
  );
}

/** Track of the focused object's curve over the whole run, with the window and the playhead. */
function TimeBar({
  frame,
  track,
  win,
  setWin,
  step,
  seek,
  playing,
  setPlaying,
  focusLabel,
  component,
  components,
  setComponent,
  compare,
  groups,
}: {
  frame: Frame["frame"];
  track: Curve | undefined;
  win: [number, number] | null;
  setWin: (w: [number, number] | null) => void;
  step: (delta: number) => void;
  seek: (t: number) => void;
  playing: boolean;
  setPlaying: (v: boolean) => void;
  focusLabel: string;
  component: string;
  components: string[];
  setComponent: (c: string) => void;
  compare: boolean;
  /** Letters of the comparisons in a group query, drawn faintly behind A. */
  groups: Letter[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const W = useWidth(box, 400);
  const H = 34,
    P = 10,
    LAB = 14;
  const { start_h: t0, end_h: t1, time_h: now } = frame;
  const x = (t: number) => P + ((W - 2 * P) * (t - t0)) / (t1 - t0 || 1);
  const at = (px: number) => t0 + clamp((px - P) / (W - 2 * P || 1), 0, 1) * (t1 - t0);
  const drag = useRef<"t" | "a" | "b" | null>(null);
  const [w0, w1] = win ?? [t0, t1];
  const minSpan = (t1 - t0) / 200;
  const rows = track?.rows ?? [];
  const groupValue = (r: CurveRow, k: number) => cellValue((r as unknown as GroupRow).groups?.[k] ?? null);
  const vals = rows.flatMap((r) => [r.a, ...(compare ? [r.b] : []), ...groups.map((_, k) => groupValue(r, k))]).filter(finite);
  const lo = vals.length ? Math.min(...vals) : 0,
    hi = vals.length ? Math.max(...vals) : 1;
  const y = (v: number) => H - 4 - ((H - 12) * (v - lo)) / (hi - lo || 1);
  const line = (get: (r: CurveRow) => number | null | undefined, gap: (r: CurveRow) => boolean | undefined = () => false) => {
    let d = "",
      open = false;
    for (const r of rows) {
      const v = get(r);
      if (!finite(v)) {
        open = false;
        continue;
      }
      d += (open && !gap(r) ? "L" : "M") + x(r.time_h).toFixed(1) + " " + y(v).toFixed(1);
      open = true;
    }
    return d;
  };
  const range = frame.range;
  const xt = hourTicks(t0, t1, W - 2 * P, 48);
  const knob = rows.length ? rows.reduce((p, r) => (Math.abs(r.time_h - now) < Math.abs(p.time_h - now) ? r : p)) : null;
  return (
    <div className={clsx(glass.capsule, css.timebar)}>
      <label className={css.lens}>
        <span className={css.srOnly}>组分</span>
        <select aria-label="组分" value={component} onChange={(e) => setComponent(e.target.value)}>
          {components.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <small>{range ? fmt(range.lo, 3) + "–" + fmt(range.hi, 3) + " " + frame.unit : frame.unit}</small>
      </label>
      <button type="button" className={css.play} aria-label={playing ? "暂停" : "播放"} onClick={() => setPlaying(!playing)}>
        {playing ? (
          <svg viewBox="0 0 14 14" aria-hidden="true">
            <rect x="2" y="1" width="3.5" height="12" rx="1" />
            <rect x="8.5" y="1" width="3.5" height="12" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 14 14" aria-hidden="true">
            <path d="M3.5 1.5v11l9-5.5z" />
          </svg>
        )}
      </button>
      <div
        className={css.track}
        ref={box}
        tabIndex={0}
        role="slider"
        aria-label={"时间 · 曲线为" + focusLabel + " " + component + "。方向键逐点，[ ] 设时间窗，空格播放"}
        aria-valuemin={t0}
        aria-valuemax={t1}
        aria-valuenow={now}
        aria-valuetext={hours(now) + " · 保存点 " + frame.index + " / " + (frame.count - 1)}
        onKeyDown={(e) => {
          const n = e.shiftKey ? 10 : 1;
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            step(e.key === "ArrowRight" ? n : -n);
          } else if (e.key === "Home") {
            e.preventDefault();
            seek(w0);
          } else if (e.key === "End") {
            e.preventDefault();
            seek(w1);
          } else if (e.key === "[") setWin([Math.min(now, w1 - minSpan), w1]);
          else if (e.key === "]") setWin([w0, Math.max(now, w0 + minSpan)]);
          else if (e.key === "Escape" && win) setWin(null);
          else if (e.key === " ") {
            e.preventDefault();
            setPlaying(!playing);
          }
        }}
      >
        <svg
          width={W}
          height={H + LAB}
          onPointerDown={(e) => {
            const px = e.clientX - (box.current?.getBoundingClientRect().left ?? 0);
            const near = (t: number) => Math.abs(px - x(t)) < 10 && Math.abs(px - x(now)) > 4;
            drag.current = win && near(w0) ? "a" : win && near(w1) ? "b" : "t";
            e.currentTarget.setPointerCapture(e.pointerId);
            if (drag.current === "t") seek(clamp(at(px), w0, w1));
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const t = at(e.clientX - (box.current?.getBoundingClientRect().left ?? 0));
            if (drag.current === "t") seek(clamp(t, w0, w1));
            else if (drag.current === "a") setWin([Math.min(t, w1 - minSpan), w1]);
            else setWin([w0, Math.max(t, w0 + minSpan)]);
          }}
          onPointerUp={(e) => {
            if (drag.current === "t") seek(clamp(at(e.clientX - (box.current?.getBoundingClientRect().left ?? 0)), w0, w1));
            drag.current = null;
          }}
          onPointerCancel={() => { drag.current = null; }}
          onDoubleClick={() => setWin(null)}
        >
          <rect className={css.rail} x={P} y={1} width={Math.max(0, W - 2 * P)} height={H - 2} rx={6} />
          <rect className={css.win} x={x(w0)} y={1} width={Math.max(0, x(w1) - x(w0))} height={H - 2} rx={6} />
          {rows.length > 1 && (
            <>
              {groups.map((l, k) => (
                <path key={l} className={clsx(css.trackLine, groupCss[l])} data-g={l} d={line((r) => groupValue(r, k))} />
              ))}
              <path className={css.trackLine} d={line((r) => r.a, (r) => r.a_gap_before)} />
              {compare && <path className={clsx(css.trackLine, css.b)} d={line((r) => r.b, (r) => r.b_gap_before)} />}
            </>
          )}
          {win && (
            <>
              <rect className={css.dim} x={P} y={1} width={Math.max(0, x(w0) - P)} height={H - 2} />
              <rect className={css.dim} x={x(w1)} y={1} width={Math.max(0, W - P - x(w1))} height={H - 2} />
              {[w0, w1].map((t, k) => (
                <g key={k} className={css.grip}>
                  <rect x={x(t) - 4} y={5} width={8} height={H - 10} rx={4} />
                  <path d={`M${x(t) - 1} ${H / 2 - 4}v8M${x(t) + 1} ${H / 2 - 4}v8`} />
                </g>
              ))}
            </>
          )}
          <line className={css.head} x1={x(now)} x2={x(now)} y1={0} y2={H} />
          {knob && finite(knob.a) && <circle className={css.knob} cx={x(now)} cy={y(knob.a)} r={4.5} />}
          {xt.map((t, i) => (
            <text key={t} x={x(t)} y={H + LAB - 2} textAnchor="middle">
              {i === xt.length - 1 ? fmt(t, 6) + " h" : fmt(t, 6)}
            </text>
          ))}
        </svg>
      </div>
      <output className={css.now} aria-live="off">
        <b>{hours(now)}</b>
        <small>
          #{frame.index} / {frame.count - 1}
        </small>
      </output>
    </div>
  );
}

/** Position of a value on the run-wide scale, logarithmic when the values span many decades. */
function scaleOf(range: Frame["frame"]["range"]) {
  if (!range) return () => null;
  const { lo, hi, positive_lo } = range;
  if (lo >= 0 && positive_lo && hi / positive_lo > logSpan) {
    const l0 = Math.log10(positive_lo),
      l1 = Math.log10(hi);
    return (v: number | null | undefined) => (finite(v) ? clamp((Math.log10(Math.max(v, positive_lo)) - l0) / (l1 - l0 || 1), 0, 1) : null);
  }
  const base = Math.min(0, lo);
  return (v: number | null | undefined) => (finite(v) ? clamp((v - base) / (hi - base || 1), 0, 1) : null);
}

function Canvas({
  model,
  request,
  runs,
  a,
  groups,
  citation,
  setBusy,
}: {
  model: Model;
  request: Request;
  runs: Run[];
  a: string;
  groups: Group[];
  citation: Citation | null;
  setBusy: (v: string) => void;
}) {
  const g = useMemo(() => model.editor, [model.project_id, model.revision]);
  const kinds = useKinds();
  const words = useWords();
  const canvas = useRef<HTMLDivElement>(null);
  const drawn = useFlowLayout(g, canvas, g, true);
  const ids = groups.map((x) => x.run_id);
  const multi = groups.length > 1;
  const b = groups.length === 1 ? ids[0] : null;
  const cited = citation?.compare_run_ids ?? (citation?.compare_run_id ? [citation.compare_run_id] : []);
  const pinned = citation && citation.run_id === a && cited.join() === ids.join() ? citation : null;
  const catalog = useQuery<{ rows: CatalogRow[]; sources: Source[] }>(
    request,
    "run-result",
    query({
      mode: "catalog",
      run_id: a,
      expected_hash: pinned?.expected_hash,
      ...(multi ? { compare_run_ids: ids, compare_hashes: pinned?.compare_hashes } : { compare_run_id: b, compare_hash: pinned?.compare_hash }),
    }),
    { allPages: true },
  );
  const sources = catalog.value?.sources;
  const fields = catalog.value?.rows.filter((r) => r.kind === "component") ?? [];
  const components = fields.map((r) => r.id);
  const family = sources?.[0]?.model_family;
  const bsm1 = family === "bsm1_open_steady" || !!weatherOf(family);
  const outlets = g.nodes.filter((n) => n.type === "output" && g.edges.some((e) => e.target === n.id && !isTransfer(e)));
  const defaultObject = pinned?.object_id && pinned.object_id !== "*" ? pinned.object_id : (outlets[0]?.id ?? g.nodes.find((n) => ["tank", "asm1", "udm"].includes(n.type))?.id ?? null);
  const [sel, select] = useState<{ type: "node" | "edge"; id: string } | null>(defaultObject ? { type: pinned?.metric==="edge" || pinned?.metric==="transfer" ? "edge" : "node", id: defaultObject } : null);
  const [lens, setLens] = useState(pinned?.component ?? "");
  const requestedComponent = components.includes(lens) ? lens : bsm1 && components.includes("S_NH") ? "S_NH" : (components[0] ?? "");
  const [at, setAt] = useState<{ index?: number; time_h?: number }>(pinned?.index !== undefined ? { index: pinned.index } : { time_h: 1e9 });
  const [win, setWin] = useState<[number, number] | null>(null);
  const [playing, setPlaying] = useState(false);
  // Queries pin the artifacts the catalog read; a group query also names its comparison runs.
  const groupHashes = sources && sources.slice(1).every((x) => x.sha256) ? sources.slice(1).map((x) => x.sha256) : undefined;
  const hashes = multi
    ? { expected_hash: pinned?.expected_hash ?? sources?.[0]?.sha256, compare_run_ids: ids, compare_hashes: pinned?.compare_hashes ?? groupHashes }
    : { expected_hash: pinned?.expected_hash ?? sources?.[0]?.sha256, compare_hash: b ? (pinned?.compare_hash ?? sources?.[1]?.sha256) : undefined };
  const frame = useQuery<Frame>(
    request,
    "run-result",
    sources && requestedComponent ? query({ mode: "frame", run_id: a, compare_run_id: b, component:requestedComponent, ...at, ...hashes }) : null,
    { allPages: true, keep: true, serialScope: JSON.stringify([a, ids, hashes, requestedComponent]) },
  );
  const f = frame.value?.frame;
  const component = f?.component ?? requestedComponent;
  const seek = (t: number) => {
    if (!f) return;
    const position = (t - f.start_h) * (f.count - 1) / (f.end_h - f.start_h || 1);
    const index = clamp(Math.ceil(position - 0.5), 0, f.count - 1);
    setAt(previous => previous.index === index ? previous : {index});
  };
  // Steps add to the point already asked for, so repeated keys move on before each frame arrives.
  const stepBy = (d: number) =>
    f && setAt((p) => ({ index: clamp((p.index ?? f.index) + d, 0, f.count - 1) }));
  // The frozen inputs that differ from A mark their nodes on the canvas, with the groups that differ.
  const diff = useQuery<{ rows: { field: string; compare_run_id?: string }[] }>(
    request,
    "run-result",
    (b || multi) && sources ? query({ mode: "inputs", run_id: a, compare_run_id: b, ...hashes, limit: 500 }) : null,
    { allPages: true },
  );
  const changed = useMemo(() => changedObjects(diff.value?.rows.map((r) => r.field) ?? []), [diff.value]);
  const changedBy = useMemo(
    () => groups.map((x) => ({ letter: x.letter, ...changedObjects(diff.value?.rows.filter((r) => r.compare_run_id === x.run_id).map((r) => r.field) ?? []) })),
    [diff.value, groups],
  );
  const bench = useQuery<{ benchmark: { passed: boolean } }>(
    request,
    "run-result",
    !b && !multi && sources && (family === "bsm1_open_steady" || weatherOf(family))
      ? { mode: family === "bsm1_open_steady" ? "bsm1" : "bsm1_weather", run_id: a, expected_hash: hashes.expected_hash, limit: 1 }
      : null,
  );
  const selectedNode = sel?.type === "node" ? g.nodes.find((n) => n.id === sel.id) : undefined;
  const selectedEdge = sel?.type === "edge" ? g.edges.find((e) => e.id === sel.id) : undefined;
  const trackObject = selectedNode ?? (selectedEdge && isTransfer(selectedEdge) ? undefined : g.nodes.find((n) => n.id === defaultObject));
  const metricOf = (n: GraphNode) => (n.type === "output" && outlets.includes(n) ? "effluent" : "node");
  const trackBase =
    trackObject && sources && component
      ? { metric: metricOf(trackObject), object_id: trackObject.id }
      : selectedEdge && isTransfer(selectedEdge) && sources && component
        ? { metric: "transfer", object_id: selectedEdge.id }
        : null;
  const track = useQuery<Curve>(request, "run-result", trackBase ? query({ mode: "curve", run_id: a, compare_run_id: b, component, ...trackBase, ...hashes }) : null, { allPages: true });
  // Playback steps through saved points once the previous frame has arrived.
  useEffect(() => {
    if (!playing || !f || frame.loading) return;
    const end = win ? win[1] : f.end_h;
    if (f.index >= f.count - 1 || f.time_h >= end - 1e-9) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setAt({ index: Math.min(f.count - 1, f.index + Math.max(1, Math.round(f.count / 240))) }), 90);
    return () => clearTimeout(t);
  }, [playing, f, frame.loading, win]);
  useEffect(() => setBusy(frame.loading && !frame.value ? "读取保存点…" : ""), [frame.loading, frame.value, setBusy]);
  const byId = useMemo(() => new Map((frame.value?.rows ?? []).map((r) => [r.kind + ":" + r.id, r])), [frame.value]);
  const scale = useMemo(() => scaleOf(f?.range ?? null), [f?.range]);
  const nodes: Node[] = useMemo(
    () =>
      canvasNodes(drawn, selectedNode?.id ?? null, (n) => {
        const r = byId.get("node:" + n.id);
        const badges: NodeReading["badges"] = [];
        if (multi) {
          const by = changedBy.filter((x) => x.nodes.has(n.id)).map((x) => x.letter);
          if (by.length) badges.push({ key: "param", label: "参数", title: "冻结输入与 A 不同：" + by.join("、"), dots: by });
        } else if (changed.nodes.has(n.id)) badges.push({ key: "param", label: "参数", title: "A 与 B 的冻结输入在此节点不同" });
        if (bench.value && n.type === "output" && bsm1 && n.id === outlets[0]?.id)
          badges.push(bench.value.benchmark.passed ? { key: "ref", label: "✓ 参考", title: "与 BSM1 参考结果逐点一致" } : { key: "ref-fail", label: "✕ 参考", title: "存在超出参考容差的点" });
        const d = r && finite(r.a) && finite(r.b) ? r.b - r.a : null;
        const reading: NodeReading = r
          ? {
              a: fmt(r.a),
              ...(b ? { b: fmt(r.b), delta: signed(d), trend: d === null ? undefined : d > 0 ? "up" : d < 0 ? "down" : "same" } : {}),
              unit: f?.unit ?? "",
              fill: scale(r.a),
              ...(b ? { fillB: scale(r.b) } : {}),
              ...(multi && {
                ticks: groups.flatMap((g, k) => {
                  const v = f?.groups?.[k]?.status === "ok" ? r.groups?.[k] : null;
                  const at = scale(v);
                  return at === null || !finite(v) ? [] : [{ letter: g.letter, at, value: fmt(v) }];
                }),
              }),
              badges,
            }
          : { a: "—", unit: "", fill: null, missing: !!frame.value, badges };
        return { __awReadOnly: true, __awReading: reading };
      }),
    [drawn, selectedNode?.id, byId, changed, changedBy, multi, groups, bench.value, b, f?.unit, f?.groups, scale, frame.value],
  );
  const edges: Edge[] = useMemo(
    () =>
      canvasEdges(drawn, {
        selected: selectedEdge?.id ?? null,
        compact: true,
        flowOf: (e: GraphEdge) => {
          const r = byId.get("edge:" + e.id);
          return r && finite(r.a) ? r.a : null;
        },
        extra: (e: GraphEdge) => {
          if (!isTransfer(e)) {
            const r = byId.get("edge:" + e.id);
            return { readOnly: true, flow: r?.a ?? null, ...(b ? { flowB: r?.b ?? null } : {}) };
          }
          const r = byId.get("transfer:" + e.id);
          return r
            ? { transferLabel: (e.data?.group || "传质") + " · " + component + " " + fmt(r.a) + (b ? " → " + fmt(r.b) : "") + " " + (f?.transfer_unit ?? "") }
            : {};
        },
      }),
    [drawn, selectedEdge?.id, byId, b, component, f?.transfer_unit],
  );
  const initialViewport = useMemo(() => readViewport(model.project_id, g.graph_id, g.viewport), [model.project_id, g.graph_id]);
  const store = () => ({
    nodes,
    edges,
    viewport: initialViewport,
    readOnly: true,
    cardWidth: 392,
    underlay: <ZoneLayer zones={zonesOf(g)} readOnly />,
    addAt: () => {},
    onConnect: () => {},
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Escape") select(null);
    },
    setSelectedNode: (n: Node | null) => (n ? select({ type: "node", id: n.id }) : select((p) => (p?.type === "node" ? null : p))),
    setSelectedEdge: (e: Edge | null) => (e ? select({ type: "edge", id: e.id }) : select((p) => (p?.type === "edge" ? null : p))),
    onNodesChange: () => {},
    onEdgesChange: () => {},
    onMoveEnd: (v: { x: number; y: number; zoom: number }) => saveViewport(model.project_id, g.graph_id, v),
  });
  if (catalog.error) return <p role="alert" className={css.notice}>{catalog.error}</p>;
  const runOf = (id: string) => runs.find((r) => r.run_id === id);
  const focus: Focus | null = selectedNode
    ? { type: "node", node: selectedNode, metric: metricOf(selectedNode), label: String(selectedNode.data.label ?? selectedNode.id), kind: String(ownValue(kinds, selectedNode.type) || selectedNode.type) }
    : selectedEdge
      ? (() => {
          const label = String(g.nodes.find((n) => n.id === selectedEdge.source)?.data.label ?? selectedEdge.source) + " → " + String(g.nodes.find((n) => n.id === selectedEdge.target)?.data.label ?? selectedEdge.target);
          return isTransfer(selectedEdge)
            ? { type: "transfer" as const, edge: selectedEdge, metric: "transfer", label, kind: "传质边" }
            : { type: "edge" as const, edge: selectedEdge, metric: null, label, kind: words.flow + "边" };
        })()
      : null;
  return (
    <>
      <div className={clsx("aw-canvas", css.canvas)} ref={canvas} tabIndex={0} aria-label="结果画布">
        <LiquidGlassDefs containerRef={canvas} />
        <ReactFlowProvider>{g.nodes.length > 0 && <FlowCanvas store={store} nodeTypes={nodeTypes} />}</ReactFlowProvider>
      </div>
      {frame.error && !frame.value && <p role="alert" className={css.notice}>{frame.error}</p>}
      {f && focus && sources && (
        <ResultCard
          key={focus.type + ":" + (focus.type === "node" ? focus.node.id : focus.edge.id)}
          request={request}
          focus={focus}
          graph={g}
          frame={frame.value!}
          runA={a}
          runB={b}
          sources={sources}
          hashes={hashes}
          runRevision={{ a: runOf(a)?.revision, b: b ? runOf(b)?.revision : undefined, model: model.revision,
            changed: !!runOf(a) && (runOf(a)?.compute_revision ?? runOf(a)?.revision) !== computeRevision(model) }}
          component={component}
          components={components}
          materials={fields.filter(r => r.quantity_class !== "intensive").map(r => r.id)}
          setComponent={setLens}
          win={win}
          setWin={setWin}
          seek={seek}
          step={stepBy}
          setIndex={(i) => setAt({ index: i })}
          select={(next) => select(next)}
          family={family}
          weatherRuns={runs.some((r) => weatherOf(r.benchmark))}
          onClose={() => select(null)}
          diffCount={multi ? undefined : diff.value?.rows.length}
          groups={multi ? groups : []}
          revisions={Object.fromEntries([a, ...ids].map((id) => [id, runOf(id)?.revision]))}
        />
      )}
      <div className={css.dock} data-dsh-control data-aw-fit="bottom">
        {f ? (
          <TimeBar
            frame={f}
            track={track.value}
            win={win}
            setWin={setWin}
            step={(d) => {
              setPlaying(false);
              stepBy(d);
            }}
            seek={seek}
            playing={playing}
            setPlaying={(v) => {
              if (v && (f.index >= f.count - 1 || f.time_h >= (win ? win[1] : f.end_h) - 1e-9)) setAt({ time_h: win ? win[0] : f.start_h });
              setPlaying(v);
            }}
            focusLabel={trackObject ? String(trackObject.data.label ?? trackObject.id) : focus?.label ?? ""}
            component={component}
            components={components}
            setComponent={setLens}
            compare={!!b}
            groups={multi ? groups.map((x) => x.letter) : []}
          />
        ) : (
          !frame.error && <div className={clsx(glass.capsule, css.timebar, css.waiting)} role="status">读取运行结果…</div>
        )}
      </div>
    </>
  );
}

export default function ResultView({
  model,
  request,
  citation,
  nav,
  emptyAction,
}: {
  model: Model;
  request: Request;
  citation: Citation | null;
  nav: React.ReactNode;
  emptyAction: { label: string; open: () => void };
}) {
  const drafts = useRef(new Map<string, unknown>());
  const history = useQuery<{ runs: Run[]; total:number }>(request, "run-list", {succeeded:true});
  const [older,setOlder]=useState<Run[]>([]);
  const [loading,setLoading]=useState(false);
  const [loadError,setLoadError]=useState(false);
  const nextPage=useRef<AbortController | null>(null);
  useEffect(()=>{
    setOlder([]);
    return ()=>{nextPage.current?.abort();nextPage.current=null;};
  },[model.project_id]);
  const runs = [...(history.value?.runs ?? []),...older];
  const total=history.value?.total ?? runs.length;
  const paging:RunMenuPaging={
    footer:[{type:"label",id:"count",text:"已载入 "+runs.length+" / "+total+" 次成功运行"},
      ...(runs.length<total ? [{id:"earlier",label:loading?"正在加载…":loadError?"重试加载更早记录":"加载更早记录",disabled:loading}] : [])],
    async loadEarlier(){
      if (nextPage.current || !runs.length) return;
      const controller=nextPage.current=new AbortController();
      setLoading(true);
      setLoadError(false);
      try {
        const page=await request("run-list",{succeeded:true,before:runs.at(-1)?.run_id},controller.signal) as {runs:Run[]};
        if (!controller.signal.aborted) setOlder(old=>[...old,...page.runs]);
      } catch {if (!controller.signal.aborted) setLoadError(true);}
      finally {if (!controller.signal.aborted) {nextPage.current=null;setLoading(false);}}
    },
  };
  const cited = citation?.compare_run_ids ?? (citation?.compare_run_id ? [citation.compare_run_id] : []);
  // A and the comparison slots B–F. A slot keeps its run while the others change.
  const [pick, setPick] = useState<{ a: string; slots: (string | null)[] }>(() => ({
    a: citation?.run_id ?? "",
    slots: Array.from({ length: maxGroups - 1 }, (_, k) => cited[k] ?? null),
  }));
  const [busy, setBusy] = useState("");
  const known = (id: string) => runs.some((r) => r.run_id === id) || id === citation?.run_id || cited.includes(id);
  const a = pick.a && known(pick.a) ? pick.a : (runs[0]?.run_id ?? "");
  const groups: Group[] = pick.slots.flatMap((id, k) => (id && id !== a && known(id) ? [{ letter: letters[k + 1], run_id: id }] : []));
  // One comparison is always B, so the canvas reads A → B.
  const settle = (slots: (string | null)[]) => {
    const left = slots.filter(Boolean);
    return left.length === 1 ? [left[0], ...slots.slice(1).map(() => null)] : slots;
  };
  const toggle = (id: string) =>
    setPick((p) => {
      const at = p.slots.indexOf(id);
      if (at >= 0) return { ...p, slots: settle(p.slots.map((x, k) => (k === at ? null : x))) };
      const free = p.slots.findIndex((x) => !x || x === a);
      return free < 0 ? p : { ...p, slots: p.slots.map((x, k) => (k === free ? id : x)) };
    });
  // A new A takes the base; the old A moves into the slot the new one leaves.
  const chooseA = (id: string) => setPick((p) => ({ a: id, slots: p.slots.map((x) => (x === id ? a : x)) }));
  const replaceB = (id: string) => setPick((p) => ({ ...p, slots: p.slots.map((x) => (x === groups[0]?.run_id ? id : x)) }));
  const foreign = citation && citation.model_id !== model.project_id;
  return (
    <section className={css.view} aria-label="仿真结果">
      <div className={css.top} data-dsh-control data-aw-fit="top">
        {runs.length > 0 && !foreign && (
          <div className={clsx(glass.capsule, css.runs)}>
            <RunChip paging={paging} tone="a" label="运行 A" runs={runs} value={a} onChange={chooseA} />
            {groups.length === 1 && <RunChip paging={paging} tone="b" label="对照运行 B" runs={runs.filter((r) => r.run_id !== a && !groups.some((g) => g.run_id === r.run_id) || r.run_id === groups[0].run_id)} value={groups[0].run_id} onChange={replaceB} />}
            <CompareMenu paging={paging} runs={runs} a={a} groups={groups} toggle={toggle} clear={() => setPick((p) => ({ ...p, slots: p.slots.map(() => null) }))} />
          </div>
        )}
        {nav}
      </div>
      {foreign ? (
        <p role="alert" className={css.notice}>
          此引用属于项目 {citation.model_id}，请在模型视图切回该项目后打开。
        </p>
      ) : history.error ? (
        <p role="alert" className={css.notice}>{history.error}</p>
      ) : !history.value ? (
        <p role="status" className={css.notice}>读取运行历史…</p>
      ) : !a ? (
        <>
          <div className={clsx("aw-canvas", css.canvas, css.idle)} aria-hidden="true" />
          <div className={css.dock} data-dsh-control data-aw-fit="bottom">
            <div className={clsx(glass.capsule, css.timebar, css.empty)}>
              <span>尚无完成的运行。预检运行后，结果会显示在这张图上。</span>
              <Button data-dsh-control variant="primary" size="sm" onClick={emptyAction.open}>
                {emptyAction.label}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <ResultDrafts.Provider value={drafts.current}>
          <Canvas key={a + "|" + groups.map((g) => g.letter + g.run_id).join()} model={model} request={request} runs={runs} a={a} groups={groups} citation={citation} setBusy={setBusy} />
        </ResultDrafts.Provider>
      )}
      {busy && <span className={css.srOnly} role="status">{busy}</span>}
    </section>
  );
}
