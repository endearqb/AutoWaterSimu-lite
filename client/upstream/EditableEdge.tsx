// AutoWaterSimu's flow edge. Hydraulic edges are translucent bands whose width follows the flow;
// double-click the flow label to edit it in place. Transfer edges are thin solid lines between
// node sides, kept clear of the bands; their parameters live in the inspector.
import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import {
  EdgeLabelRenderer,
  getSmoothStepPath,
  useInternalNode,
  useStore,
  type EdgeProps,
  type InternalNode,
} from "@xyflow/react";
import { CanvasActions } from "../ProcessNode";
import {
  arrowHead,
  backOff,
  bandArrowHalf,
  bandArrowLength,
  BAND_MIN,
  into,
  hydraulicRail,
  hydraulicStroke,
  rectOf,
  transferRoute,
  type Lane,
  type HydraulicDrawing,
  type Point,
  type Port,
  type Side,
} from "../edgeGeometry";
import { EdgeFocusContext, EdgeHoverContext } from "./hoverContext";
import css from "./EditableEdge.module.css";

/** A hydraulic edge between the two nodes of a transfer edge, as the workbench passes it. */
export type LaneRef = {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  width: number;
};
type EdgeData = {
  __awDiff?: string;
  kind?: string;
  flow?: unknown;
  compactFlow?: boolean;
  labelPosition?: number;
  approach?: number;
  drawing?: HydraulicDrawing;
  repeatedFlow?: boolean;
  band?: number;
  avoidCenter?: boolean;
  group?: string;
  transferLabel?: string;
  lanes?: LaneRef[];
  /** Result canvas: flows are read from a run and cannot be edited. */
  readOnly?: boolean;
  flowB?: number | null;
};

const TRANSFER_ARROW = 7;
const PLACE = { right: "translate(8px, -50%)", above: "translate(-50%, calc(-100% - 6px))" };
/** Straight run React Flow keeps at each port of a smooth-step edge. */
const STUB = 20;

function FlowEditor({ id, flow, revision }: { id: string; flow: unknown; revision: number }) {
  const actions = useContext(CanvasActions);
  const input = useRef<HTMLInputElement>(null);
  const original = flow == null ? "" : String(flow);
  const [text, setText] = useState(original);
  const [error, setError] = useState("");
  // The revision seen when editing began, so a concurrent change is reported as a conflict.
  const [base] = useState(revision);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  async function commit() {
    if (done.current) return;
    if (text.trim() === original) return actions?.setEditing(null);
    const value = text.trim() === "" ? null : Number(text);
    if (value !== null && !(Number.isFinite(value) && value >= 0)) {
      setError("请输入非负数值");
      return;
    }
    done.current = true;
    if (await actions?.setFlow(id, value, base)) actions?.setEditing(null);
    else {
      done.current = false;
      setError("未保存，请核对后重试或按 Esc 放弃");
    }
  }
  return (
    <span className={css.editor}>
      <input
        ref={input}
        className={clsx("nodrag", "nopan", css.input)}
        aria-label={id + " 流量 (m³/h)"}
        aria-invalid={!!error || undefined}
        title={error || undefined}
        inputMode="decimal"
        value={text}
        placeholder="未设流量"
        onChange={(e) => {
          setError("");
          setText(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            done.current = true;
            actions?.setEditing(null);
          }
        }}
      />
      <span className={css.unit}>m³/h</span>
    </span>
  );
}

const offsetFrom = (p: Point, side: Side, length: number) => backOff({ ...p, side }, length);

/** Where the flow label sits: a spread position along the path, or off the middle of the gap. */
function useLabelPoint(path: React.RefObject<SVGPathElement | null>, d: string, fraction: unknown, avoidCenter: boolean) {
  const [point, setPoint] = useState<Point | null>(null);
  useLayoutEffect(() => {
    const el = path.current;
    if (!el || !d) return;
    const length = el.getTotalLength();
    if (typeof fraction === "number") {
      const p = el.getPointAtLength(length * fraction);
      return setPoint({ x: p.x, y: p.y });
    }
    // A transfer line between the same nodes crosses the middle of this path's horizontal run;
    // slide the label along that run so it does not cover the line.
    const m = length / 2,
      a = el.getPointAtLength(m - 2),
      b = el.getPointAtLength(m + 2);
    if (!avoidCenter || Math.abs(a.y - b.y) > 0.5 || length < 140) return setPoint(null);
    const options = [el.getPointAtLength(m - 44), el.getPointAtLength(m + 44)].filter((q) => Math.abs(q.y - a.y) < 0.5);
    setPoint(options.length ? options.reduce((u, v) => (v.x < u.x ? v : u)) : null);
  }, [d, fraction, avoidCenter]);
  return point;
}

function FlowBand(props: EdgeProps) {
  const actions = useContext(CanvasActions);
  const hovered = useContext(EdgeHoverContext);
  const focused = useContext(EdgeFocusContext);
  const overview = useStore(state => state.transform[2] < 0.8);
  const maskId = useId();
  const data = (props.data ?? {}) as EdgeData;
  const width = Math.max(BAND_MIN, Number(data.band) || BAND_MIN);
  const arrow = bandArrowLength(width);
  const source = { x: props.sourceX, y: props.sourceY },
    target = { x: props.targetX, y: props.targetY };
  const end = offsetFrom(target, props.targetPosition, arrow);
  // Center on the unshortened ends so transfer lines can be laid parallel to this band.
  const s = offsetFrom(source, props.sourcePosition, STUB),
    t = offsetFrom(target, props.targetPosition, STUB);
  const corner = Math.max(5, width);
  const rail = hydraulicRail({ ...source, side: props.sourcePosition }, { ...target, side: props.targetPosition }, data.approach, corner);
  const planned = hydraulicStroke(data.drawing, { ...source, side:props.sourcePosition }, { ...target, side:props.targetPosition }, arrow, corner);
  const [d, x, y] = planned && data.drawing ? [planned, data.drawing.label.x, data.drawing.label.y] : getSmoothStepPath({
    ...props,
    targetX: end.x,
    targetY: end.y,
    centerX: rail?.centerX ?? (s.x + t.x) / 2,
    centerY: rail?.centerY ?? (s.y + t.y) / 2,
    borderRadius: corner,
  });
  const path = useRef<SVGPathElement>(null);
  const point = useLabelPoint(path, !planned || data.avoidCenter ? d : "", data.labelPosition, !!data.avoidCenter);
  const label = (data.avoidCenter ? point : null) ?? (planned && data.drawing ? data.drawing.label : null) ??
    rail?.label ?? point ?? { x, y };
  const editing = actions?.editing?.type === "edge" && actions.editing.id === props.id;
  const active = props.selected || hovered?.id === props.id;
  const unset = data.flow == null || data.flow === "";
  const hideLabel = overview && data.repeatedFlow && !active && focused !== props.id && !editing && !data.__awDiff;
  const gaps = planned ? data.drawing?.gaps : undefined;
  const bounds = data.drawing?.points;
  return (
    <>
      {!!gaps?.length && bounds && (() => {
        const xs = bounds.map(p => p.x), ys = bounds.map(p => p.y);
        const region = { x:Math.min(...xs)-30,y:Math.min(...ys)-30,width:Math.max(...xs)-Math.min(...xs)+60,height:Math.max(...ys)-Math.min(...ys)+60 };
        return <defs><mask id={maskId} maskUnits="userSpaceOnUse" {...region}>
          <rect {...region} fill="white" />
          {gaps.map((g,i) => <circle key={i} cx={g.x} cy={g.y} r={12} fill="black" />)}
        </mask></defs>;
      })()}
      <path
        ref={path}
        d={d}
        mask={gaps?.length ? `url(#${maskId})` : undefined}
        className={css.band}
        style={{ strokeWidth: width }}
        data-active={active || undefined}
        data-unset={unset || undefined}
      />
      <path
        d={arrowHead(target, into(props.targetPosition), arrow, bandArrowHalf(width))}
        className={css.bandArrow}
        data-active={active || undefined}
      />
      <path d={d} className="react-flow__edge-interaction" fill="none" strokeOpacity={0} strokeWidth={Math.max(20, width + 8)} />
      <EdgeLabelRenderer>
        <span
          className={clsx("aw-flow-label", "nodrag", "nopan", css.label, css.flowLabel, active && css.selected, hovered?.group && css.dimmed)}
          data-edge={props.id}
          data-collapsed={hideLabel || undefined}
          data-diff={(data as { __awDiff?: string }).__awDiff}
          style={{ transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)` }}
          onClick={(e) => {
            e.stopPropagation();
            actions?.selectEdge(props.id);
          }}
          onDoubleClick={(e) => {
            if (data.readOnly) return;
            e.stopPropagation();
            actions?.setEditing({ type: "edge", id: props.id });
          }}
        >
          {editing && !data.readOnly ? (
            <FlowEditor id={props.id} flow={data.flow} revision={actions.revision} />
          ) : unset && data.flowB === undefined ? (
            "未设流量"
          ) : (
            <>
              {unset ? "未设流量" : data.compactFlow && typeof data.flow === "number" ? Number(data.flow.toFixed(2)) : String(data.flow)}
              {data.flowB !== undefined && (
                <>
                  <span className={css.unit}> → </span>
                  {typeof data.flowB === "number" ? Number(data.flowB.toFixed(2)) : "—"}
                </>
              )}
              <span className={css.unit}> m³/h</span>
            </>
          )}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}

type Node = InternalNode | undefined;
function rect(node: Node) {
  const { width, height } = node?.measured ?? {};
  if (!node || !width || !height) return null;
  return rectOf(node.internals.positionAbsolute, width, height);
}
/** A handle's attachment point on the node border, as React Flow anchors edges. */
function portOf(node: Node, type: "source" | "target", id: string | null | undefined): Port | null {
  const bounds = node?.internals.handleBounds?.[type];
  const handle = (id ? bounds?.find((h) => h.id === id) : bounds?.[0]) ?? null;
  if (!node || !handle) return null;
  const x = node.internals.positionAbsolute.x + handle.x,
    y = node.internals.positionAbsolute.y + handle.y,
    side = handle.position as Side;
  const { width: w, height: h } = handle;
  if (side === "top") return { side, x: x + w / 2, y };
  if (side === "bottom") return { side, x: x + w / 2, y: y + h };
  if (side === "left") return { side, x, y: y + h / 2 };
  return { side: "right", x: x + w, y: y + h / 2 };
}

function TransferLine(props: EdgeProps) {
  const hovered = useContext(EdgeHoverContext);
  const data = (props.data ?? {}) as EdgeData;
  const src = useInternalNode(props.source),
    tgt = useInternalNode(props.target);
  const A = rect(src),
    B = rect(tgt);
  if (!A || !B) return null;
  const lanes: Lane[] = [];
  for (const lane of data.lanes ?? []) {
    const forward = lane.source === props.source;
    const a = forward ? portOf(src, "source", lane.sourceHandle) : portOf(src, "target", lane.targetHandle);
    const b = forward ? portOf(tgt, "target", lane.targetHandle) : portOf(tgt, "source", lane.sourceHandle);
    if (a && b) lanes.push({ a, b, width: lane.width });
  }
  const route = transferRoute(A, B, lanes);
  let d: string, head: string, x: number, y: number, place: "right" | "above";
  if (route.kind === "line") {
    const { from, to } = route,
      length = Math.hypot(to.x - from.x, to.y - from.y) || 1,
      u = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    d = `M${from.x},${from.y} L${to.x - u.x * TRANSFER_ARROW},${to.y - u.y * TRANSFER_ARROW}`;
    head = arrowHead(to, u, TRANSFER_ARROW, 4);
    [x, y, place] = [(from.x + to.x) / 2, (from.y + to.y) / 2, route.label];
  } else {
    const { from, to, centerX, centerY } = route,
      end = backOff(to, TRANSFER_ARROW);
    [d, x, y] = getSmoothStepPath({
      sourceX: from.x,
      sourceY: from.y,
      sourcePosition: from.side as EdgeProps["sourcePosition"],
      targetX: end.x,
      targetY: end.y,
      targetPosition: to.side as EdgeProps["targetPosition"],
      centerX,
      centerY,
    });
    head = arrowHead(to, into(to.side), TRANSFER_ARROW, 4);
    place = "right";
  }
  const inGroup = !!data.group && hovered?.group === data.group;
  const active = props.selected || hovered?.id === props.id;
  return (
    <>
      <path d={d} className={css.transfer} data-group={inGroup || undefined} data-active={active || undefined} />
      <path d={head} className={css.transferArrow} data-active={active || undefined} />
      <path d={d} className="react-flow__edge-interaction" fill="none" strokeOpacity={0} strokeWidth={16} />
      {active && data.transferLabel && (
        <EdgeLabelRenderer>
          <span
            className={clsx("nodrag", "nopan", css.label, css.transferLabel)}
            data-edge={props.id}
            style={{ transform: `${PLACE[place]} translate(${x}px, ${y}px)` }}
          >
            {data.transferLabel}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

function EditableEdge(props: EdgeProps) {
  const hovered = useContext(EdgeHoverContext);
  const transfer = (props.data as EdgeData | undefined)?.kind === "transfer";
  // While a transfer group is under the pointer, everything outside it steps back.
  const dimmed = !!hovered?.group && !(transfer && (props.data as EdgeData).group === hovered.group);
  // A pending proposal marks the links it adds, changes or removes.
  const diff = (props.data as { __awDiff?: string } | undefined)?.__awDiff;
  return (
    <g className={clsx(dimmed && css.dimmed)} data-diff={diff}>
      {transfer ? <TransferLine {...props} /> : <FlowBand {...props} />}
    </g>
  );
}
export default React.memo(EditableEdge);
