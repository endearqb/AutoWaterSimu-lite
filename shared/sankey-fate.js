// Where one quantity in a node set comes from and where it goes, from a run-sankey reply. The
// result card draws it and aw_read_result(mode=sankey) reports it, so both read the same terms
// under the same keys: n:<node> for transport, p:<process> for reactions, st, res.

/** @typedef {"in" | "out" | "near" | "bnd" | "rx" | "st" | "res"} Cat */
/** @typedef {{key: string, name: string, value: number, cat: Cat}} Item */
/** @typedef {{section: string, key: string, name: string, v: number}} Row */
/** @typedef {{section: string, key: string, name: string, values: (number | null)[]}} Merged */
/**
 * @typedef {{id: string, label: string, role: string, zone?: string, storage?: number | null,
 *   reaction?: {source: string, total: number | null, processes: {index: number, name: string, value: number}[]}}} FateNode
 */

/** Terms smaller than this share of all sources fold into one row, or hide when structural. */
export const minorShare = 0.005;

/**
 * Sources and destinations of the node set `scope`, with flows inside it cancelled.
 * @param {{nodes: FateNode[], flows: {from: string, to: string, kind: string, value: number}[]}} data
 * @param {Set<string>} scope
 * @returns {{sources: Item[], sinks: Item[], total: number, residual: number | null, split: boolean}}
 */
export function fate(data, scope) {
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  /** @type {Map<string, Item>} */
  const across = new Map();
  let transport = 0;
  for (const f of data.flows) {
    const from = scope.has(f.from),
      to = scope.has(f.to);
    if (from === to) continue;
    const other = from ? f.to : f.from,
      v = to ? f.value : -f.value;
    const role = byId.get(other)?.role;
    /** @type {Cat} */
    const cat = f.kind === "boundary" ? "bnd" : role === "internal" ? "near" : role === "outlet" ? "out" : "in";
    const row = across.get(other) ?? { key: "n:" + other, name: byId.get(other)?.label ?? other, value: 0, cat };
    row.value += v;
    across.set(other, row);
    transport += v;
  }
  /** @type {Map<string, Item>} */
  const processes = new Map();
  let reaction = 0,
    split = true;
  /** @type {number | null} */
  let storage = 0;
  for (const id of scope) {
    const n = byId.get(id);
    if (!n || n.role !== "internal") continue;
    storage = storage === null || n.storage == null ? null : storage + n.storage;
    const r = n.reaction;
    if (!r || r.source === "none") continue;
    if (r.source === "recomputed") {
      for (const p of r.processes) {
        const row = processes.get(p.name) ?? { key: "p:" + p.name, name: p.name, value: 0, cat: /** @type {Cat} */ ("rx") };
        row.value += p.value;
        processes.set(p.name, row);
        reaction += p.value;
      }
    } else if (r.total !== null) {
      // A ledger remainder is one number per node; summing nodes would cancel production in one
      // pool against consumption in another.
      split = false;
      processes.set("r:" + id, { key: "r:" + id, name: n.label + (r.source === "fixed" ? " 定值维持" : " 反应"), value: r.total, cat: "rx" });
      reaction += r.total;
    }
  }
  const terms = [...across.values(), ...processes.values()];
  if (storage !== null) terms.push({ key: "st", name: storage < 0 ? "库存减少" : "库存增加", value: -storage, cat: "st" });
  // Positive residual: inventory rose more than the flows and reactions explain.
  const residual = storage === null ? null : storage - transport - reaction;
  if (residual !== null) terms.push({ key: "res", name: "未闭合", value: residual, cat: "res" });
  // Terms at rounding level of the largest one are arithmetic noise, e.g. a conserved quantity's process.
  const noise = 1e-9 * Math.max(0, ...terms.map((t) => Math.abs(t.value)));
  const sources = terms.filter((t) => t.value > noise);
  const sinks = terms.filter((t) => t.value < -noise).map((t) => ({ ...t, value: -t.value }));
  const total = sources.reduce((s, t) => s + t.value, 0);
  /** @param {Item[]} list @param {string} other */
  const tidy = (list, other) => {
    /** @type {Cat[]} */
    const order = ["in", "out", "near", "bnd", "rx", "st", "res"];
    const small = list.filter((t) => t.cat === "rx" && t.value < minorShare * total);
    const kept = list.filter((t) => !small.includes(t) && !((t.cat === "st" || t.cat === "res") && t.value < minorShare * total));
    if (small.length) kept.push({ key: "p:" + other, name: small.length === 1 ? small[0].name : "其他过程", value: small.reduce((s, t) => s + t.value, 0), cat: "rx" });
    return kept.sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat) || (a.cat === "rx" ? b.value - a.value : 0));
  };
  return { sources: tidy(sources, "+"), sinks: tidy(sinks, "-"), total, residual, split };
}

/**
 * The fate as table rows; sources and sinks keep apart under a +/− prefix.
 * @param {{sources: {key: string, name: string, value: number}[], sinks: {key: string, name: string, value: number}[]}} d
 * @returns {Row[]}
 */
export function fateRows(d) {
  return [
    ...d.sources.map((t) => ({ section: "来源", key: "+" + t.key, name: t.name, v: t.value })),
    ...d.sinks.map((t) => ({ section: "去向", key: "-" + t.key, name: t.name, v: t.value })),
  ];
}

/**
 * One row per key across runs, in the first run's order; a run without the term reads 0.
 * @param {Row[][]} runs
 * @returns {Merged[]}
 */
export function mergeRows(runs) {
  /** @type {Map<string, Merged>} */
  const out = new Map();
  /** @type {string[]} */
  const sections = [];
  runs.forEach((rows, j) =>
    rows.forEach((r) => {
      if (!sections.includes(r.section)) sections.push(r.section);
      const m = out.get(r.key) ?? { section: r.section, key: r.key, name: r.name, values: runs.map(() => 0) };
      m.values[j] = (m.values[j] ?? 0) + r.v;
      out.set(r.key, m);
    }),
  );
  return [...out.values()].sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section));
}
