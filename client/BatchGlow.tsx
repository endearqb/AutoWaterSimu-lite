import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tally } from "./BatchProgress";
import { useWorkspaceFrame } from "./RunGlow";
import type { BatchItem } from "./runPages";
import css from "./BatchGlow.module.css";

type Ending = "success" | "partial" | "failure" | "cancelled";

/** How each terminal state closes, and how long its keyframes in the stylesheet take. */
const endings: Record<string, [Ending, number]> = {
  succeeded: ["success", 4500],
  partial: ["partial", 2650],
  failed: ["failure", 2100],
  interrupted: ["failure", 2100],
  cancelled: ["cancelled", 1200],
};
/** The rainbow runs this much faster while a batch closes. */
const CLOSING_RATE = 3;

export const batchLit = (batches: BatchItem[]) => batches.find(b => b.accepted && !b.terminal);

/**
 * Decorative edge light for a whole batch: a rainbow that advances clockwise from the
 * top centre by the share of rows done, the same count the run bar shows in text.
 */
export default function BatchGlow({ batches, enabled }: { batches: BatchItem[]; enabled: boolean }) {
  const live = batchLit(batches), id = live?.sim_batch_id;
  const [watched, setWatched] = useState<{ id?: string; ending?: [Ending, number] }>({ id });
  const [anchor, frame] = useWorkspaceFrame();
  const light = useRef<HTMLDivElement>(null);

  // Only a batch watched while live gets the closing light, not one opened from history.
  // Switching during render keeps the flow running from the last row into the ending.
  if (id !== watched.id) {
    const seen = id ? undefined : batches.find(b => b.sim_batch_id === watched.id);
    setWatched({ id, ending: seen && endings[seen.state] });
  }
  const { ending } = watched;
  useEffect(() => {
    if (!ending) return;
    const timer = setTimeout(() => setWatched({}), ending[1]);
    return () => clearTimeout(timer);
  }, [ending]);

  // Before the first row finishes, only its breathing segment can turn red.
  const share = live ? tally(live).done / live.total : 0;
  const [lastLit, setLastLit] = useState(0);
  if (live) {
    const reach = share || 1 / live.total;
    if (reach !== lastLit) setLastLit(reach);
  }
  const phase = !enabled ? "idle" : live ? live.state === "stopping" ? "stopping" : "running" : ending?.[0] ?? "idle";
  const lit = phase === "failure" ? lastLit : phase === "success" || phase === "partial" ? 1 : share;

  // Each strip follows one stretch of the ring. Whole numbers of rainbows and waves keep it seamless.
  useLayoutEffect(() => {
    const el = light.current;
    if (!frame || !el) return;
    const observer = new ResizeObserver(() => {
      const w = frame.clientWidth, h = frame.clientHeight, ring = 2 * (w + h);
      if (!ring) return;
      const set = (name: string, value: number) => el.style.setProperty(name, String(value));
      set("--ring", ring);
      set("--band", ring / Math.max(1, Math.round(ring / 900)));
      set("--gap", ring / Math.max(2, Math.round(ring / 170)));
      const places: [number, string][] = [
        [w / 2, `translate(${w / 2}px, 0)`],
        [h, `translate(${w}px, 0) rotate(90deg)`],
        [w, `translate(${w}px, ${h}px) rotate(180deg)`],
        [h, `translate(0, ${h}px) rotate(270deg)`],
        [w / 2, "none"],
      ];
      let start = 0;
      places.forEach(([length, at], i) => {
        const strip = (el.children[i] as HTMLElement).style;
        strip.setProperty("--start", String(start));
        strip.setProperty("--length", String(length));
        strip.transform = at;
        start += length;
      });
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame]);

  // Changing the rate of the running flow keeps its phase, so the colours never jump.
  useEffect(() => {
    const rate = phase === "success" || phase === "partial" ? CLOSING_RATE : 1;
    for (const flow of light.current?.querySelectorAll("." + css.flow) ?? [])
      for (const a of flow.getAnimations()) a.updatePlaybackRate(rate);
  }, [phase]);

  return (
    <>
      <span ref={anchor} hidden />
      {frame &&
        createPortal(
          <div
            ref={light}
            className={css.glow}
            data-aw-role="batch-glow"
            data-state={phase}
            style={{ "--aw-lit": lit.toFixed(4), "--next": live ? (1 / live.total).toFixed(4) : 0 } as React.CSSProperties}
            aria-hidden="true"
          >
            {[0, 1, 2, 3, 4].map(i => (
              <div key={i} className={css.strip}>
                <div className={css.aura}><b className={css.flow} /></div>
                <div className={css.line}><b className={css.flow} /><b className={css.wave} /></div>
                <div className={css.current}><b className={css.flow} /></div>
                <div className={css.comet}><b /></div>
                <div className={css.burst}><b className={css.flow} /></div>
                <div className={css.tone}><i className={css.wash} /><i className={css.edge} /></div>
              </div>
            ))}
          </div>,
          frame,
        )}
    </>
  );
}
