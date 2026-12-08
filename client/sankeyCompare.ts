// Rows behind the fate and process Sankeys, for the table view, the copy text and comparisons:
// each row has a stable key, so the same term in run A and in runs B–F lines up.
import type { FlowModel, Term } from "./flowSankey";
import type { Merged, Row } from "../shared/sankey-fate.js";
export { fateRows, mergeRows } from "../shared/sankey-fate.js";
export type { Merged, Row };

/** A comparison run and its saved point aligned with A's, or null when it has none there. */
export type Comparand = { letter: string; run_id: string; index: number | null; reason?: string };

const kindName: Record<Term["kind"], string> = { boundary: "边界交换 · ", gen: "反应生成 · ", con: "反应消耗 · ", store: "", res: "" };
export function flowRows(M: FlowModel, recycle = "回流"): Row[] {
  const label = (id: string) => M.groups.get(id)?.label ?? id;
  const terms = (list: Term[], section: string) =>
    list.flatMap((T) => [...T.items].map(([g, v]) => ({ section, key: "s:" + T.id + "|" + g, name: kindName[T.kind] + T.label + " · " + label(g), v })));
  const backward = new Set(M.loops.map((e) => e.key));
  return [
    ...terms(M.src, "来源"),
    ...M.edges.filter((e) => e.v > 0).map((e) => ({ section: backward.has(e.key) ? recycle : "节点之间", key: "e:" + e.key, name: label(e.a) + " → " + label(e.b), v: e.v })),
    ...terms(M.snk, "去向"),
  ];
}

/** Tab-separated text for a spreadsheet: section, term, one column per run, and B − A for a pair. */
export function tsv(rows: Merged[], letters: string[], unit: string, text: (v: number) => string) {
  const pair = letters.length === 2;
  const head = ["区段", "项", ...letters.map((l) => l + " (" + unit + ")"), ...(pair ? [letters[1] + "−" + letters[0], "变化 %"] : [])];
  const body = rows.map((r) => {
    const [a, b] = r.values;
    const delta = pair && a !== null && b !== null ? b - a : null;
    return [r.section, r.name, ...r.values.map((v) => (v === null ? "" : text(v))), ...(pair ? [delta === null ? "" : text(delta), delta !== null && a ? ((100 * delta) / a).toFixed(2) : ""] : [])];
  });
  return [head, ...body].map((cells) => cells.map((c) => c.replace(/[\t\n]/g, " ")).join("\t")).join("\n");
}
