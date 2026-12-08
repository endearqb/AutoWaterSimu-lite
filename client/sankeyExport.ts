// Report figures from the Sankeys on screen: the drawn SVGs with every theme token resolved to a
// fixed colour, under a title line (quantity, view, time, unit) and above the legend and the runs
// they come from, so the file reads the same outside the host.

const props = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linejoin",
  "opacity", "font-family", "font-size", "font-weight", "font-variant-numeric",
] as const;
const ns = "http://www.w3.org/2000/svg";

/** A copy of `svg` whose elements carry their computed paint inline instead of classes. */
function resolved(svg: SVGSVGElement) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll("*")],
    to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((el, i) => {
    const out = to[i] as SVGElement;
    const cs = getComputedStyle(el);
    out.setAttribute("style", props.map((p) => p + ":" + cs.getPropertyValue(p)).join(";"));
    for (const a of ["class", "tabindex", "role", "aria-label", "aria-hidden"]) out.removeAttribute(a);
  });
  return copy;
}

/** The first opaque background colour behind `el`, else white. */
function background(el: Element | null): string {
  for (; el; el = el.parentElement) {
    const c = getComputedStyle(el).backgroundColor;
    if (c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c)) return c;
  }
  return "#fff";
}

export type FigureMeta = { title: string; subtitle: string; legend: { label: string; color: string; dashed?: boolean }[]; runs: string[] };

/** Legend swatches as drawn on screen, read from the legend list's items. */
export function legendOf(list: Element | null): FigureMeta["legend"] {
  return [...(list?.querySelectorAll("li") ?? [])].map((li) => {
    const i = li.querySelector("i");
    const cs = i ? getComputedStyle(i) : null;
    const dashed = cs?.borderStyle === "dashed";
    return { label: li.textContent?.trim() ?? "", color: dashed ? cs!.borderColor : (cs?.backgroundColor ?? "#888"), dashed };
  });
}

/** One SVG document: title, each panel with its heading, legend and the runs underneath. */
export function composeFigure(panels: { heading?: string; svg: SVGSVGElement }[], meta: FigureMeta, host: Element) {
  const bg = background(host);
  const text = getComputedStyle(host).color || "#111";
  const font = getComputedStyle(host).fontFamily;
  const pad = 16;
  const pw = Math.max(...panels.map((p) => p.svg.width.baseVal.value));
  // Side-by-side panels keep two to a row when they fit a report page.
  const cols = panels.length > 1 && 2 * pw + 24 <= 1400 ? 2 : 1;
  const W = Math.max(360, cols * pw + (cols - 1) * 24) + 2 * pad;
  const doc = document.createElementNS(ns, "svg");
  doc.setAttribute("xmlns", ns);
  const add = (tag: string, attrs: Record<string, string | number>, content?: string) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (content !== undefined) el.textContent = content;
    doc.appendChild(el);
    return el;
  };
  add("rect", { x: 0, y: 0, width: "100%", height: "100%", fill: bg });
  let y = pad + 14;
  add("text", { x: pad, y, fill: text, "font-family": font, "font-size": 15, "font-weight": 600 }, meta.title);
  y += 18;
  add("text", { x: pad, y, fill: text, "fill-opacity": 0.7, "font-family": font, "font-size": 12 }, meta.subtitle);
  y += 14;
  // Legend swatches in one wrapping row.
  let x = pad;
  y += 12;
  for (const l of meta.legend) {
    const w = 14 + [...l.label].reduce((s, ch) => s + (ch.charCodeAt(0) < 256 ? 6.6 : 12), 0) + 14;
    if (x + w > W - pad) {
      x = pad;
      y += 18;
    }
    add("rect", l.dashed ? { x, y: y - 9, width: 9, height: 9, rx: 2, fill: "none", stroke: l.color, "stroke-dasharray": "2 1.5" } : { x, y: y - 9, width: 9, height: 9, rx: 2, fill: l.color });
    add("text", { x: x + 13, y, fill: text, "fill-opacity": 0.8, "font-family": font, "font-size": 11 }, l.label);
    x += w;
  }
  y += 12;
  for (let i = 0; i < panels.length; i += cols) {
    const row = panels.slice(i, i + cols);
    const head = row.some((p) => p.heading) ? 20 : 0;
    row.forEach((p, j) => {
      const x0 = pad + j * (pw + 24);
      if (p.heading) add("text", { x: x0, y: y + 16, fill: text, "font-family": font, "font-size": 12, "font-weight": 600 }, p.heading);
      const g = add("g", { transform: `translate(${x0},${y + head})` });
      const copy = resolved(p.svg);
      for (const child of [...copy.childNodes]) g.appendChild(child);
    });
    y += head + Math.max(...row.map((p) => p.svg.height.baseVal.value)) + 8;
  }
  for (const r of meta.runs) {
    y += 15;
    add("text", { x: pad, y, fill: text, "fill-opacity": 0.6, "font-family": font, "font-size": 10.5 }, r);
  }
  const H = Math.ceil(y + pad);
  doc.setAttribute("width", String(W));
  doc.setAttribute("height", String(H));
  doc.setAttribute("viewBox", `0 0 ${W} ${H}`);
  return { svg: doc, width: W, height: H };
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = name;
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves the composed figure as SVG, or as PNG at twice its size. */
export async function exportFigure(figure: ReturnType<typeof composeFigure>, name: string, format: "svg" | "png") {
  const text = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(figure.svg);
  if (format === "svg") return save(new Blob([text], { type: "image/svg+xml" }), name + ".svg");
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = figure.width * 2;
  canvas.height = figure.height * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.scale(2, 2);
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("PNG 编码失败");
  save(blob, name + ".png");
}

/**
 * An ASCII file name from its parts: browsers drop a download name with other characters and
 * fall back to "download", so Chinese labels stay in the figure and out of the name.
 */
export const fileName = (parts: (string | number)[]) =>
  ["sankey", ...parts].map((x) => String(x).replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_+|_+$/g, "")).filter(Boolean).join("_").slice(0, 96);
