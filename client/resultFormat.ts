// Number and axis formatting shared by the result charts, the canvas readouts and the time bar.
import { useLayoutEffect, useState, type RefObject } from "react";

/** Values spanning more than this ratio are read on a logarithmic scale. */
export const logSpan = 200;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Up to `p` significant digits, grouped, never in exponent form for readable magnitudes. */
export function fmt(v: number | null | undefined, p = 4) {
  if (!finite(v)) return "—";
  const r = Number(v.toPrecision(p));
  if (r !== 0 && (Math.abs(r) >= 1e9 || Math.abs(r) < 1e-4)) return r.toExponential(Math.max(0, p - 1));
  return r.toLocaleString("en-US", { maximumFractionDigits: 6 });
}
export function signed(v: number | null | undefined, p = 3) {
  if (!finite(v)) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + fmt(Math.abs(v), p);
}
export const hours = (t: number | null | undefined) => (finite(t) ? fmt(t, 6) + " h" : "—");
export function percent(a: number | null | undefined, b: number | null | undefined) {
  return finite(a) && finite(b) && Math.abs(a) > 1e-12 ? ((b - a) / Math.abs(a)) * 100 : null;
}

/** A round step (1, 2, 2.5, 5 × 10^k) giving about `n` intervals over [lo, hi]. */
export function niceStep(lo: number, hi: number, n = 4) {
  const raw = (hi - lo || Math.abs(hi) || 1) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999) ?? 10 * p;
}
function decimals(step: number) {
  let d = 0;
  while (d < 6 && Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) > 1e-6) d++;
  return d;
}
/** Axis label: full under 10,000, compact above; one decimal count per axis. */
export function tickLabel(v: number, step: number) {
  if (Math.abs(v) < step * 1e-9) return "0";
  if (step >= 1000) return (v / 1000).toLocaleString("en-US", { maximumFractionDigits: decimals(step / 1000) }) + "K";
  const d = decimals(step);
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
/** Value ticks covering [lo, hi] on round numbers. */
export function valueTicks(lo: number, hi: number, n = 4) {
  // A span within float noise of the values (a few ulps of a large flow) is drawn as a flat line: a step below
  // one ulp would never advance the loop below.
  if (hi - lo < Math.max(1e-12, 1e-9 * Math.max(Math.abs(lo), Math.abs(hi)))) {
    const pad = Math.abs(hi) * 0.1 || 1;
    lo -= pad;
    hi += pad;
  }
  const step = niceStep(lo, hi, n);
  const y0 = Math.floor(lo / step + 1e-9) * step,
    y1 = Math.ceil(hi / step - 1e-9) * step;
  const ticks = Array.from({ length: Math.round((y1 - y0) / step) + 1 }, (_, i) => Number((y0 + i * step).toFixed(10)));
  return { ticks, step, lo: y0, hi: y1 };
}
/** Hour ticks for a time window, at most one per `minGap` pixels. */
export function hourTicks(t0: number, t1: number, px: number, minGap = 56) {
  const max = Math.max(2, Math.floor(px / minGap));
  const span = t1 - t0 || 1;
  const steps = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 72, 168, 336, 720, 1440, 2400];
  const step = steps.find((s) => span / s <= max) ?? niceStep(t0, t1, max);
  const out: number[] = [];
  for (let t = Math.ceil(t0 / step - 1e-9) * step; t <= t1 + 1e-9; t += step) out.push(Number(t.toFixed(6)));
  return out;
}

export function useWidth(ref: RefObject<HTMLElement | null>, fallback = 300) {
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e && e.contentRect.width > 0) setW(Math.floor(e.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}
