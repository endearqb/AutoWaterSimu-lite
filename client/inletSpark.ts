// The inflow curve drawn on an inlet node once a time series is imported. A node is about 120 px
// wide, so long files are reduced to the lowest and highest flow in each time slice: the peaks a
// diurnal pattern is read by stay visible however many rows the file has.

export type InletSeries = { columns: string[]; units: string[]; times_h: number[]; values: number[][]; source?: { name?: string } };
export type InletSpark = { d: string; min: number; max: number; unit: string; end: number; points: number };

/** Path in a `width` × `height` box (y grows downward) for the flow column, or null without one. */
export function inletSpark(s: InletSeries | undefined, width = 100, height = 12, slices = 120): InletSpark | null {
  const j = s?.columns?.indexOf("flow") ?? -1;
  if (!s || j < 0 || s.times_h.length < 2) return null;
  const t = s.times_h,
    v = s.values.map((row) => row[j]);
  const t0 = t[0],
    end = t[t.length - 1],
    span = end - t0 || 1;
  let min = Infinity,
    max = -Infinity;
  for (const x of v) {
    if (x < min) min = x;
    if (x > max) max = x;
  }
  const range = max - min;
  const X = (h: number) => ((width * (h - t0)) / span).toFixed(2);
  // A flat series sits in the middle of the box rather than on an edge.
  const Y = (q: number) => (range ? height - (height * (q - min)) / range : height / 2).toFixed(2);
  const keep: number[] = [];
  if (t.length <= slices * 2) for (let i = 0; i < t.length; i++) keep.push(i);
  else {
    let i = 0;
    for (let k = 0; k < slices; k++) {
      const until = t0 + (span * (k + 1)) / slices;
      let lo = -1,
        hi = -1;
      for (; i < t.length && (t[i] <= until || k === slices - 1); i++) {
        if (lo < 0 || v[i] < v[lo]) lo = i;
        if (hi < 0 || v[i] > v[hi]) hi = i;
      }
      if (lo < 0) continue;
      // Keep the two extremes in time order so the line does not run backwards.
      keep.push(...(lo === hi ? [lo] : lo < hi ? [lo, hi] : [hi, lo]));
    }
    // The first and last rows stay so the line spans the whole node.
    if (keep[0] !== 0) keep.unshift(0);
    if (keep[keep.length - 1] !== t.length - 1) keep.push(t.length - 1);
  }
  const d = keep.map((p, i) => (i ? "L" : "M") + X(t[p]) + " " + Y(v[p])).join("");
  return { d, min, max, unit: s.units[j], end, points: t.length };
}
