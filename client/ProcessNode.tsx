// Ported from AutoWaterSimu's DefaultNode/InputNode: four-sided handles that appear on
// hover or selection, and an in-place name editor. Every edit is saved as a revision.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { useUpdateNodeInternals, Handle, Position, type Connection, type Edge } from "@xyflow/react";
import { ownValue } from "../shared/document.js";
import { autoPortOffset } from "../shared/flow-layout.js";
import { HoverContext } from "./upstream/hoverContext";
import type { Letter } from "./resultData";
import groupCss from "./groups.module.css";
import css from "./ProcessNode.module.css";
import { inletSpark, type InletSeries } from "./inletSpark";
import { useKinds, useWords } from "./vocabulary";

/** What the result canvas shows on a node at the current saved point. */
export type NodeReading = {
  a: string;
  b?: string;
  delta?: string;
  /** Direction of B−A, so the change does not rely on colour. */
  trend?: "up" | "down" | "same";
  unit: string;
  /** Position of A on the run-wide scale of this component, 0 to 1. */
  fill: number | null;
  fillB?: number | null;
  /** Comparison groups at this point, as positions on A's track; groups without a value are left out. */
  ticks?: { letter: Letter; at: number; value: string }[];
  /** `dots` names the comparison groups (B–F) a badge applies to. */
  badges?: { key: string; label: string; title: string; dots?: Letter[] }[];
  missing?: boolean;
};

/** A UDM reactor's model on the model canvas: its status and the signs of its matrix. */
export type UdmBadge = { label: string; tone: string; signs: ("+" | "-" | "expr" | "")[][] };

function UdmMark({ u }: { u: UdmBadge }) {
  return (
    <>
      {u.signs.length > 0 ? (
        <span className={css.glyph} style={{ gridTemplateColumns: `repeat(${u.signs[0].length}, 6px)` }} aria-hidden="true">
          {u.signs.flat().map((v, i) => (
            <i key={i} data-sign={v || undefined} />
          ))}
        </span>
      ) : (
        <span className={clsx(css.glyph, css.glyphEmpty)} aria-hidden="true" />
      )}
      <span className={css.badges}>
        <span className={css.badge} data-tone={u.tone} title={"反应模型 · " + u.label}>
          {u.label}
        </span>
      </span>
    </>
  );
}

const short = (v: number) => String(Number(v.toPrecision(4)));

/** An inlet's imported flow series, drawn across the foot of the node. */
function InletCurve({ s }: { s: InletSeries }) {
  const words = useWords();
  const c = useMemo(() => inletSpark(s), [s]);
  if (!c) return null;
  const label = `${words.inlet}流量 ${short(c.min)}–${short(c.max)} ${c.unit} · ${short(c.end)} h`;
  return (
    <svg className={css.spark} viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label={label}>
      <title>{[s.source?.name, label, c.points + " 点"].filter(Boolean).join(" · ")}</title>
      <path d={c.d} pathLength={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export type CanvasEditing = { type: "node" | "edge"; id: string } | null;
export type CanvasActionsValue = {
  editing: CanvasEditing;
  setEditing(next: CanvasEditing): void;
  rename(id: string, label: string, revision: number): Promise<boolean>;
  setFlow(id: string, value: number | null, revision: number): Promise<boolean>;
  selectEdge(id: string): void;
  revision: number;
};
// Canvas edits reach the workbench through this context so each one goes through the revision check.
export const CanvasActions = createContext<CanvasActionsValue | null>(null);

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];
const HANDLE_HIDE_DELAY_MS = 500;
const notSelf = (c: Edge | Connection) => c.source !== c.target;

function useHandleVisibility(id: string, selected: boolean) {
  const hovered = useContext(HoverContext).hoveredNodeId === id;
  const [visible, setVisible] = useState(selected);
  useEffect(() => {
    if (hovered || selected) {
      setVisible(true);
      return;
    }
    // A short grace period lets the pointer travel from the node onto a handle.
    const timer = setTimeout(() => setVisible(false), HANDLE_HIDE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hovered, selected]);
  return visible;
}

function NameEditor({ id, name, revision }: { id: string; name: string; revision: number }) {
  const actions = useContext(CanvasActions);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(name);
  const [failed, setFailed] = useState(false);
  // The revision seen when editing began, so a concurrent change is reported as a conflict.
  const [base] = useState(revision);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  async function commit() {
    if (done.current) return;
    done.current = true;
    const next = text.trim();
    if (!next || next === name) return actions?.setEditing(null);
    if (await actions?.rename(id, next, base)) actions?.setEditing(null);
    else {
      done.current = false;
      setFailed(true);
    }
  }
  return (
    <input
      ref={input}
      className={clsx("nodrag", css.nameInput)}
      aria-label={id + " 名称"}
      aria-invalid={failed || undefined}
      value={text}
      onChange={(e) => {
        setFailed(false);
        setText(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          done.current = true;
          actions?.setEditing(null);
        }
      }}
    />
  );
}

function Reading({ r }: { r: NodeReading }) {
  if (r.missing) return <small className={css.meta}>不在此运行</small>;
  const bar = (v: number | null | undefined, cls: string) =>
    v == null ? null : <i className={cls} style={{ width: Math.max(2, 100 * v) + "%" }} />;
  return (
    <>
      <span className={css.reading}>
        <b>{r.a}</b>
        {r.b !== undefined && (
          <>
            <span className={css.arrow} aria-hidden="true">→</span>
            <b>{r.b}</b>
          </>
        )}
        <small>{r.unit}</small>
      </span>
      {r.delta !== undefined && (
        <small className={css.delta} data-trend={r.trend}>
          {r.trend === "up" ? "▲" : r.trend === "down" ? "▼" : ""} {r.delta}
        </small>
      )}
      <span className={css.gauge} aria-hidden="true" title={r.ticks?.map((t) => t.letter + " " + t.value).join(" · ") || undefined}>
        {bar(r.fill, css.gaugeA)}
        {bar(r.fillB, css.gaugeB)}
        {r.ticks?.map((t) => (
          <i key={t.letter} className={clsx(css.tick, groupCss[t.letter])} style={{ left: 100 * t.at + "%" }} />
        ))}
      </span>
      {!!r.badges?.length && (
        <span className={css.badges}>
          {r.badges.map((b) => (
            <span key={b.key} className={css.badge} data-badge={b.key} title={b.title}>
              {b.label}
              {b.dots?.map((l) => (
                <i key={l} className={clsx(groupCss.dot, groupCss[l])} aria-hidden="true" />
              ))}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

function ProcessNode({ id, data, selected, type }) {
  const update = useUpdateNodeInternals();
  const actions = useContext(CanvasActions);
  const kinds = useKinds();
  const reading: NodeReading | undefined = data.__awReading;
  const udm: UdmBadge | undefined = data.__awUdm;
  const series: InletSeries | undefined = data.__awSeries;
  // While a connection waits for its end, nodes say whether they can take it.
  const pick: "yes" | "no" | undefined = data.__awPick;
  // A pending proposal marks what it adds, changes or removes; proposed nodes cannot be edited.
  const diff: { diff: "add" | "mod" | "gone"; was?: string; tag?: string; focus?: boolean } | undefined = data.__awDiff;
  const ghost = diff?.diff === "add" || diff?.diff === "gone";
  const readOnly = !!data.__awReadOnly || ghost;
  const visible = useHandleVisibility(id, !!selected) && !readOnly;
  const space = data.__awPortSpace?.offsets instanceof Map ? data.__awPortSpace : undefined;
  const portKey = JSON.stringify([data.__awPorts, space && [...space.offsets]]);
  useEffect(() => {
    update(id);
  }, [id, portKey, update]);
  // Connected ports render first so edges without a handle ID keep their original anchor.
  function handles(direction: "source" | "target", fallback: Position, open: boolean) {
    const ids: (string | null)[] = data.__awPorts?.[direction] ?? [];
    const sides = ids.map(
      (hid) => (/^(top|bottom|left|right)(?:-|$)/.exec(hid || "")?.[1] as Position) || fallback,
    );
    const connected = ids.map((hid, i) => {
      const side = sides[i],
        same = sides.filter((s) => s === side).length;
      const offset = (space?.offsets.get(direction + ":" + hid) ?? autoPortOffset(hid) ??
        ((1 + sides.slice(0, i).filter((s) => s === side).length) * 100) / (same + 1)) + "%";
      return (
        <Handle
          key={direction + String(hid)}
          id={hid ?? undefined}
          type={direction}
          position={side}
          className={css.handle}
          isValidConnection={notSelf}
          style={side === Position.Top || side === Position.Bottom ? { left: offset } : { top: offset }}
        />
      );
    });
    if (!open) return connected;
    const free = SIDES.filter((side) => !sides.includes(side)).map((side) => (
      <Handle
        key={direction + side}
        id={side + "-" + direction}
        type={direction}
        position={side}
        className={css.handle}
        isValidConnection={notSelf}
      />
    ));
    return [...connected, ...free];
  }
  const kind = ownValue(kinds, type) || type;
  const name = String(data.label || kind);
  const meta = [name !== kind && kind, ["tank", "udm"].includes(type) && data.volume != null && data.volume + " m³"]
    .filter(Boolean)
    .join(" · ");
  const editing = actions?.editing?.type === "node" && actions.editing.id === id;
  return (
    <div
      data-kind={type}
      data-handles={visible ? "on" : "off"}
      data-reading={!!data.__awReadOnly || undefined}
      data-pick={pick}
      data-diff={diff?.diff}
      data-focus={diff?.focus || undefined}
      style={space && { "--aw-port-width": space.width + "px", "--aw-port-height": space.height + "px" } as React.CSSProperties}
      className={clsx("aw-node", css.node, selected && ["aw-selected", css.selected])}
      onDoubleClick={(e) => {
        if (readOnly) return;
        e.stopPropagation();
        actions?.setEditing({ type: "node", id });
      }}
    >
      {/* Inlets take no inflow and outlets send none; the host enforces the same rule. */}
      {handles("target", Position.Left, type !== "input" && !readOnly)}
      {editing ? (
        <NameEditor id={id} name={String(data.label ?? "")} revision={actions.revision} />
      ) : (
        <strong className={css.name}>
          {diff?.was && diff.was !== name && <s className={css.was}>{diff.was}</s>}
          {name}
        </strong>
      )}
      {diff?.tag && <span className={css.diffTag}>{diff.tag}</span>}
      {reading ? <Reading r={reading} /> : meta && <small className={css.meta}>{meta}</small>}
      {!reading && udm && <UdmMark u={udm} />}
      {!reading && series && <InletCurve s={series} />}
      {handles("source", Position.Right, type !== "output" && !readOnly)}
    </div>
  );
}
export const nodeTypes = {
  input: ProcessNode,
  tank: ProcessNode,
  asm1: ProcessNode,
  udm: ProcessNode,
  output: ProcessNode,
};
