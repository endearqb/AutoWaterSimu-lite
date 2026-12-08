// Floating node palette over the canvas, after AutoWaterSimu's BaseToolbarContainer and
// NodePalette: drag a kind onto the canvas or activate it to add one at the view centre.
// The same pill opens the process data sheet at the bottom of the canvas.
import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { useReactFlow } from "@xyflow/react";
import glass from "./liquidGlass.module.css";
import css from "./CanvasPalette.module.css";

const storageKey = "autowatersimu-lite:palette";
// A collapsed palette leaves room for the top floating pills when the sidebar is narrow.
const NARROW_PX = 720;

function readOpen(): boolean | null {
  try {
    const value = localStorage.getItem(storageKey);
    return value === "open" ? true : value === "closed" ? false : null;
  } catch {
    return null;
  }
}
function saveOpen(open: boolean) {
  try {
    localStorage.setItem(storageKey, open ? "open" : "closed");
  } catch {
    // The choice is a per-viewer convenience; the palette still works without storage.
  }
}

export default function CanvasPalette({
  kinds,
  add,
  disabled,
  startCollapsed = false,
  dataOpen,
  toggleData,
}: {
  kinds: [string, string][];
  add: (type: string, at: { x: number; y: number }) => void;
  disabled: boolean;
  startCollapsed?: boolean;
  dataOpen: boolean;
  toggleData: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();
  // A diagram opens for inspection. Expanding its tools applies to this view only.
  const [choice, setChoice] = useState<boolean | null>(() => startCollapsed ? false : readOpen());
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const canvas = box.current?.closest(".aw-canvas");
    if (!canvas) return;
    const observer = new ResizeObserver(() => setWide(canvas.clientWidth >= NARROW_PX));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  const open = choice ?? wide;
  function toggle(next: boolean) {
    setChoice(next);
    if (!startCollapsed) saveOpen(next);
  }
  // Add near the centre of the visible canvas, at the first spot clear of existing nodes.
  function addAtCentre(type: string) {
    const r = box.current?.closest(".aw-canvas")?.getBoundingClientRect();
    if (!r) return;
    const centre = flow.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    const size = { w: 120, h: 48 }, gap = 24;
    const taken = flow.getNodes().map((n) => ({
      x: n.position.x,
      y: n.position.y,
      w: n.measured?.width ?? size.w,
      h: n.measured?.height ?? size.h,
    }));
    const free = (x: number, y: number) =>
      taken.every((t) => x + size.w + gap <= t.x || t.x + t.w + gap <= x || y + size.h + gap <= t.y || t.y + t.h + gap <= y);
    // Search rings of grid offsets around the centre, nearest first.
    const step = { x: size.w + gap, y: size.h + gap };
    let at = { x: centre.x - size.w / 2, y: centre.y - size.h / 2 };
    search: for (let ring = 0; ring < 8; ring++)
      for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const x = centre.x - size.w / 2 + dx * ring * step.x, y = centre.y - size.h / 2 + dy * ring * step.y;
        if (free(x, y)) {
          at = { x, y };
          break search;
        }
      }
    add(type, { x: Math.round(at.x), y: Math.round(at.y) });
  }
  return (
    <div ref={box} className={css.anchor}>
      <div className={clsx(glass.capsule, css.pill)}>
        <button
          type="button"
          className={css.pillButton}
          aria-expanded={open}
          aria-label={open ? "收起节点面板" : "展开节点面板"}
          onClick={() => toggle(!open)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM11 9v4M9 11h4" />
          </svg>
          <span className={css.label}>节点</span>
        </button>
        <span className={css.divider} aria-hidden="true" />
        <button type="button" className={css.pillButton} aria-pressed={dataOpen} aria-label="工艺数据" onClick={toggleData}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6 6.5v6" />
          </svg>
          <span className={css.label}>数据</span>
        </button>
      </div>
      {open && (
        <div className={clsx(glass.panel, css.panel)} role="group" aria-label="添加节点">
          <div className={css.kinds}>
            {kinds.map(([type, label]) => (
              <button
                key={type}
                type="button"
                data-kind={type}
                className={css.kind}
                aria-label={"添加" + label}
                title="拖到画布，或点击添加到视图中央"
                disabled={disabled}
                draggable={!disabled}
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/aw-node", type);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onClick={() => addAtCentre(type)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
