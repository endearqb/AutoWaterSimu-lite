// A live workbench inside the manual: the plugin's registered 水处理建模 tab, mounted in a frame
// shaped like the DSH pane it lives in. Callouts are measured from the rendered controls, so they
// follow the real layout at every width.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Button } from "./primitives";
import { OPEN_EVENT, WorkbenchTab, resetSession, session, type SceneName } from "./host";
import css from "./Live.module.css";

export type Callout = { selector: string; label: string; detail?: string };
type Box = { left: number; top: number; width: number; height: number } | null;

const noNavigation = () => ({ tab: { navigation: undefined } });

/** Mounts its children once the frame first comes near the viewport. */
function useNear(ref: React.RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      rootMargin: "600px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return near;
}

/** True on touch-first screens, where a drag over the canvas would pan it instead of the page. */
function useCoarse() {
  const query = "(pointer: coarse)";
  const [coarse, setCoarse] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setCoarse(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return coarse;
}

function useBoxes(frame: React.RefObject<HTMLElement | null>, callouts: readonly Callout[], on: boolean) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  useEffect(() => {
    if (!on || !callouts.length) return;
    const measure = () => {
      const root = frame.current;
      if (!root) return;
      const origin = root.getBoundingClientRect();
      const next = callouts.map(({ selector }) => {
        const el = root.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return null;
        return { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height };
      });
      setBoxes((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    measure();
    const timer = setInterval(measure, 500);
    const ro = new ResizeObserver(measure);
    if (frame.current) ro.observe(frame.current);
    return () => {
      clearInterval(timer);
      ro.disconnect();
    };
  }, [on, callouts]);
  return boxes;
}

export default function Live({
  id,
  scene,
  pane = "sidebar",
  height,
  compact = height,
  caption,
  callouts = [],
  resettable,
}: {
  id: string;
  scene: SceneName | null;
  /** sidebar: the DSH right sidebar tab; main: the full-size page from the left sidebar. */
  pane?: "sidebar" | "main";
  height: number;
  /** Frame height on phone-width screens. */
  compact?: number;
  caption: React.ReactNode;
  callouts?: readonly Callout[];
  resettable?: boolean;
}) {
  const sessionId = useMemo(() => session(id, scene), [id, scene]);
  const frame = useRef<HTMLDivElement>(null);
  const near = useNear(frame);
  const [mount, setMount] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const boxes = useBoxes(frame, callouts, near);
  // On touch screens the frame lets the page scroll until the reader taps it, and locks again once
  // it scrolls out of view, so a long manual never traps a swipe inside a canvas.
  const coarse = useCoarse();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const el = frame.current;
    if (!el || !armed) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => !e.isIntersecting) && setArmed(false));
    io.observe(el);
    return () => io.disconnect();
  }, [armed]);
  const guarded = coarse && !armed;
  // A chat receipt's 查看预览 / 打开工作台 brings this frame into view.
  useLayoutEffect(() => {
    const onOpen = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== sessionId) return;
      frame.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlash(true);
      setTimeout(() => setFlash(false), 1400);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [sessionId]);
  const box = active === null ? null : boxes[active];
  return (
    <figure className={clsx(css.figure, pane === "main" && css.wide)} data-live={id}>
      <div ref={frame} className={css.frame} data-pane={pane} data-flash={flash || undefined} style={{ "--h": height + "px", "--h-compact": compact + "px" } as React.CSSProperties}>
        {pane === "sidebar" && (
          <div className={css.tabbar} aria-hidden>
            <span className={css.tab}>水处理建模</span>
          </div>
        )}
        <div className={css.pane}>
          {near && <WorkbenchTab key={mount} sessionId={sessionId} useTabInfo={noNavigation} />}
          {guarded && near && (
            <button type="button" className={css.guard} onClick={() => setArmed(true)}>
              <span>轻点以操作</span>
            </button>
          )}
        </div>
        {callouts.length > 0 && (
          <div className={css.marks} aria-hidden>
            {boxes.map(
              (b, i) =>
                b && (
                  <span key={i} className={css.badge} data-active={active === i || undefined}
                    style={{ left: Math.max(4, b.left - 9), top: Math.max(4, b.top - 9) }}>
                    {i + 1}
                  </span>
                ),
            )}
            {box && <span className={css.ring} style={{ left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8 }} />}
          </div>
        )}
      </div>
      <figcaption className={css.caption}>
        <span>{caption}</span>
        {coarse && armed && (
          <Button variant="outline" size="sm" onClick={() => setArmed(false)}>
            完成
          </Button>
        )}
        {resettable && (
          <Button variant="outline" size="sm" onClick={() => {
            resetSession(sessionId);
            setMount((n) => n + 1);
          }}>
            重置示例
          </Button>
        )}
      </figcaption>
      {callouts.length > 0 && (
        <ol className={css.legend}>
          {callouts.map((c, i) => (
            <li key={c.selector} tabIndex={0} data-active={active === i || undefined}
              onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(i)} onBlur={() => setActive(null)}>
              <span className={css.num}>{i + 1}</span>
              <strong>{c.label}</strong>
              {c.detail && <span className={css.detail}>{c.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </figure>
  );
}
