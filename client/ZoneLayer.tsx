// Canvas zones: a tinted area behind the nodes it names. It follows its members as they move;
// the name tab selects the zone and drags its nodes together.
import React, { useRef } from "react";
import clsx from "clsx";
import { useStore, ViewportPortal, type ReactFlowState } from "@xyflow/react";
import type { Zone } from "./canvasGraph";
import css from "./ZoneLayer.module.css";

export type ZoneView = Zone & { diff?: "add" | "mod" | "gone"; was?: string };
export type ZoneDrag = { id: string; dx: number; dy: number };

const PAD = 16;
const TAB = 26;
const diffTags = { add: "新增", mod: "修改", gone: "解散" };

type Box = { x: number; y: number; w: number; h: number };
const boxKey = (s: ReactFlowState) => {
  // Re-render only when a node's place or size changes, not on every store update.
  let key = "";
  for (const n of s.nodeLookup.values())
    key += n.id + ":" + n.internals.positionAbsolute.x + "," + n.internals.positionAbsolute.y + "," +
      (n.measured.width ?? 0) + "," + (n.measured.height ?? 0) + ";";
  return key;
};

function useBoxes(zones: ZoneView[]) {
  useStore(boxKey);
  const lookup = useStore((s) => s.nodeLookup);
  const boxes = new Map<string, Box>();
  for (const z of zones) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of z.node_ids) {
      const n = lookup.get(id);
      if (!n) continue;
      const { x, y } = n.internals.positionAbsolute;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + (n.measured.width ?? 120));
      y1 = Math.max(y1, y + (n.measured.height ?? 48));
    }
    if (x0 !== Infinity) boxes.set(z.id, { x: x0 - PAD, y: y0 - PAD - TAB, w: x1 - x0 + 2 * PAD, h: y1 - y0 + 2 * PAD + TAB });
  }
  return boxes;
}

export default function ZoneLayer({
  zones,
  selected = null,
  readOnly = false,
  onSelect,
  onDrag,
  onDragEnd,
}: {
  zones: ZoneView[];
  selected?: string | null;
  readOnly?: boolean;
  onSelect?: (id: string) => void;
  /** The zone's nodes follow the pointer, in flow units from where the drag began. */
  onDrag?: (drag: ZoneDrag) => void;
  onDragEnd?: (drag: ZoneDrag) => void;
}) {
  const boxes = useBoxes(zones);
  const zoom = useStore((s) => s.transform[2]);
  const drag = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  if (!zones.length) return null;
  const delta = (e: React.PointerEvent) => ({
    id: drag.current!.id,
    dx: Math.round((e.clientX - drag.current!.x) / zoom),
    dy: Math.round((e.clientY - drag.current!.y) / zoom),
  });
  return (
    <ViewportPortal>
      <div className={css.layer}>
        {zones.map((z) => {
          const b = boxes.get(z.id);
          if (!b) return null;
          const live = !readOnly && !z.diff;
          return (
            <div
              key={z.id}
              className={css.zone}
              data-color={z.color}
              data-diff={z.diff}
              data-selected={selected === z.id || undefined}
              style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: b.w, height: b.h }}
            >
              <button
                type="button"
                className={clsx(css.tab, "nopan", "nodrag")}
                data-zone-id={z.id}
                aria-pressed={live ? selected === z.id : undefined}
                aria-label={"分区 " + z.label + "，" + z.node_ids.length + " 个节点"}
                disabled={!live}
                tabIndex={live ? 0 : -1}
                onPointerDown={(e) => {
                  if (!live || e.button !== 0) return;
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { id: z.id, x: e.clientX, y: e.clientY, moved: false };
                }}
                onPointerMove={(e) => {
                  if (!drag.current) return;
                  const d = delta(e);
                  if (!drag.current.moved && Math.hypot(d.dx * zoom, d.dy * zoom) < 3) return;
                  drag.current.moved = true;
                  onDrag?.(d);
                }}
                onPointerUp={(e) => {
                  if (!drag.current) return;
                  const d = delta(e),
                    moved = drag.current.moved;
                  drag.current = null;
                  if (moved) onDragEnd?.(d);
                  else onSelect?.(z.id);
                }}
                onPointerCancel={() => {
                  if (drag.current?.moved) onDragEnd?.({ id: drag.current.id, dx: 0, dy: 0 });
                  drag.current = null;
                }}
                onClick={(e) => {
                  // Keyboard activation; a pointer press is handled on release.
                  if (e.detail === 0 && live) onSelect?.(z.id);
                }}
              >
                {z.was && z.was !== z.label && <s>{z.was}</s>}
                <span>{z.label}</span>
                <small aria-hidden="true">{z.node_ids.length}</small>
                {z.diff && <em>{diffTags[z.diff]}</em>}
              </button>
            </div>
          );
        })}
      </div>
    </ViewportPortal>
  );
}
