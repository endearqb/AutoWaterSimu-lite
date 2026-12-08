// Physically inspired convex-bezel SVG displacement filters for Chromium Liquid Glass.
// Each capsule/panel inside the canvas container gets its own filter whose refraction map is
// generated at the element's real size and corner radius, so the bezel keeps an even width
// instead of being stretched from a fixed-size map.
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import glass from "./liquidGlass.module.css";

const MAP_CACHE = new Map<string, string>();
const MAP_CACHE_LIMIT = 48;
const FILTER_VAR = "--aw-liquid-filter";
const RESIZE_DELAY_MS = 100;

type NavigatorWithUAData = Navigator & {
  userAgentData?: { brands?: { brand: string }[] };
};

/**
 * Only Chromium/Electron engines execute SVG url(#id) filters inside CSS backdrop-filter;
 * Safari and Firefox reject url() and drop backdrop-filter to none without re-evaluating
 * CSS custom property fallbacks. Guarding on Chromium keeps pure CSS blur() active elsewhere.
 */
function supportsSvgBackdropFilter(): boolean {
  if (typeof navigator === "undefined") return false;
  const brands = (navigator as NavigatorWithUAData).userAgentData?.brands;
  if (Array.isArray(brands) && brands.length > 0) {
    return brands.some((b) => /Chrom(ium|e)|Edge/i.test(b.brand));
  }
  const ua = navigator.userAgent || "";
  return /\b(?:Chrome|Chromium|Edg|Electron)\//.test(ua) && !/\b(?:Firefox|FxiOS)\//.test(ua);
}

/**
 * Generates an 8-bit PNG displacement map for a convex glass bezel around a rounded rect.
 * R channel = horizontal shift (128 = 0), G channel = vertical shift (128 = 0).
 *
 * Uses a smooth sin(pi * t) bezel profile that tapers to 0 at both the outer boundary (d = 0)
 * and the flat interior (d >= bezel), refracting backdrop pixels smoothly across the rim
 * while keeping the center crisp and legible.
 */
function buildBevelMap(width: number, height: number, radius: number, bezel: number): string {
  const key = `${width}x${height}r${radius}b${bezel}`;
  const cached = MAP_CACHE.get(key);
  if (cached) {
    // Refresh recency so the size in use is evicted last.
    MAP_CACHE.delete(key);
    MAP_CACHE.set(key, cached);
    return cached;
  }
  if (typeof document === "undefined") return "";

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const img = ctx.createImageData(width, height);
  const data = img.data;
  const hx = width / 2;
  const hy = height / 2;
  const r = Math.min(radius, hx, hy);
  const bx = hx - r;
  const by = hy - r;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5 - hy;
    const ay = Math.abs(py);
    const qy = ay - by;

    for (let x = 0; x < width; x++) {
      const px = x + 0.5 - hx;
      const ax = Math.abs(px);
      const qx = ax - bx;

      let sdf: number;
      let nx: number;
      let ny: number;

      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1;
        sdf = len - r;
        nx = (Math.sign(px) * qx) / len;
        ny = (Math.sign(py) * qy) / len;
      } else {
        const edgeDist = Math.max(qx, qy);
        sdf = edgeDist - r;
        if (qx > qy) {
          nx = Math.sign(px);
          ny = 0;
        } else {
          nx = 0;
          ny = Math.sign(py);
        }
      }

      const d = -sdf;
      let dx = 0;
      let dy = 0;

      if (d > 1 && d < bezel) {
        const t = (d - 1) / (bezel - 1);
        const lens = Math.sin(Math.PI * t) * Math.pow(1 - t, 0.4);
        dx = -nx * lens;
        dy = -ny * lens;
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + dx * 127)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 127)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL("image/png");
  MAP_CACHE.set(key, url);
  if (MAP_CACHE.size > MAP_CACHE_LIMIT) MAP_CACHE.delete(MAP_CACHE.keys().next().value!);
  return url;
}

type LensKind = "capsule" | "panel";
type Lens = { id: string; kind: LensKind; map: string; width: number; height: number };

const OPTICS: Record<LensKind, { blur: number; scale: number; saturate: number }> = {
  // Pill / capsule bars: light optical blur + vibrant glass saturation
  capsule: { blur: 3, scale: 22, saturate: 1.65 },
  // Rounded floating tool panels: slightly softer blur for legibility
  panel: { blur: 4.2, scale: 20, saturate: 1.55 },
};

/** Bezel width in CSS px: capsules keep their former ~1/3-height rim, panels a fixed rim. */
function bezelFor(kind: LensKind, width: number, height: number): number {
  if (kind === "panel") return 24;
  return Math.max(8, Math.min(22, Math.round(Math.min(width, height) * 0.34)));
}

function sameLenses(a: Lens[], b: Lens[]): boolean {
  return a.length === b.length && a.every((l, i) => l.id === b[i].id && l.map === b[i].map && l.kind === b[i].kind);
}

export default function LiquidGlassDefs({ containerRef }: { containerRef: React.RefObject<HTMLDivElement | null> }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [lenses, setLenses] = useState<Lens[]>([]);
  // Element -> filter id pairs waiting for their <filter> to be in the DOM.
  const pending = useRef(new Map<HTMLElement, string>());

  useEffect(() => {
    const root = containerRef.current;
    if (!root || !supportsSvgBackdropFilter()) return;
    const selector = `.${glass.capsule}, .${glass.panel}`;
    const ids = new WeakMap<HTMLElement, string>();
    const tracked = new Set<HTMLElement>();
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;

    const release = (el: HTMLElement) => {
      el.style.removeProperty(FILTER_VAR);
      pending.current.delete(el);
    };

    const update = () => {
      clearTimeout(timer);
      timer = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
      const found = new Set(root.querySelectorAll<HTMLElement>(selector));
      for (const el of tracked) {
        if (found.has(el)) continue;
        resize.unobserve(el);
        tracked.delete(el);
        release(el);
      }
      const next: Lens[] = [];
      for (const el of found) {
        if (!tracked.has(el)) {
          tracked.add(el);
          resize.observe(el);
        }
        // The backdrop layer fills the padding box; transforms (press scale) do not change it.
        const width = el.clientWidth;
        const height = el.clientHeight;
        if (width < 4 || height < 4) {
          release(el);
          continue;
        }
        const kind: LensKind = el.classList.contains(glass.panel) ? "panel" : "capsule";
        const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        const map = buildBevelMap(width, height, radius, bezelFor(kind, width, height));
        if (!map) {
          release(el);
          continue;
        }
        let base = ids.get(el);
        if (!base) {
          base = `aw-liquid-${uid}-${++seq}`;
          ids.set(el, base);
        }
        // A new id per size makes the element's filter reference change, so Chromium rebuilds the
        // backdrop filter instead of keeping one built from the previous map.
        const id = `${base}-${width}x${height}`;
        next.push({ id, kind, map, width, height });
        if (el.style.getPropertyValue(FILTER_VAR) !== `url(#${id})`) {
          // A filter already in the DOM can be used now; a new one waits for the next commit.
          if (document.getElementById(id)) el.style.setProperty(FILTER_VAR, `url(#${id})`);
          else pending.current.set(el, id);
        }
      }
      setLenses((prev) => (sameLenses(prev, next) ? prev : next));
    };

    // Resizes settle first so window or sidebar drags do not regenerate maps every frame;
    // the previous map stays applied meanwhile.
    const resize = new ResizeObserver(() => {
      if (frame) return;
      clearTimeout(timer);
      timer = setTimeout(update, RESIZE_DELAY_MS);
    });
    // React Flow mutates the canvas constantly; only react when glass chrome mounts or unmounts.
    const touchesGlass = (nodes: NodeList) =>
      Array.from(nodes).some((n) => n instanceof Element && (n.matches(selector) || n.querySelector(selector) !== null));
    const mutations = new MutationObserver((records) => {
      if (frame) return;
      if (records.some((r) => touchesGlass(r.addedNodes) || touchesGlass(r.removedNodes))) {
        clearTimeout(timer);
        frame = requestAnimationFrame(update);
      }
    });
    mutations.observe(root, { childList: true, subtree: true });
    update();

    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      for (const el of tracked) release(el);
      tracked.clear();
    };
  }, [containerRef, uid]);

  // Point elements at their filters only once the matching <filter> has been committed.
  useLayoutEffect(() => {
    for (const [el, id] of pending.current) {
      if (lenses.some((l) => l.id === id)) {
        el.style.setProperty(FILTER_VAR, `url(#${id})`);
        pending.current.delete(el);
      }
    }
  }, [lenses]);

  if (!lenses.length) return null;

  return (
    <svg aria-hidden="true" focusable="false" className={glass.defs}>
      <defs>
        {lenses.map(({ id, kind, map, width, height }) => {
          const optics = OPTICS[kind];
          return (
            <filter
              key={id}
              id={id}
              data-liquid-filter={kind}
              x="0%"
              y="0%"
              width="100%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur in="SourceGraphic" stdDeviation={optics.blur} edgeMode="duplicate" result="soft" />
              <feFlood floodColor="rgb(128,128,128)" result="neutral" />
              {/* Explicit px size: percentages resolve to an empty image inside backdrop-filter. */}
              <feImage href={map} x="0" y="0" width={width} height={height} preserveAspectRatio="none" result="disp" />
              <feComposite in="disp" in2="neutral" operator="over" result="safeDisp" />
              <feDisplacementMap
                in="soft"
                in2="safeDisp"
                scale={optics.scale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="refracted"
              />
              <feColorMatrix in="refracted" type="saturate" values={String(optics.saturate)} />
            </filter>
          );
        })}
      </defs>
    </svg>
  );
}
