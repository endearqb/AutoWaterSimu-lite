// The project's component bases and ready-made composites. Kept apart from composites.js so
// that the document model, which the generic compiler loads, never reaches benchmark units.
import { isIntensive } from "./intensive.js";
import { basisAliases } from "./udm-units.js";
import { bsm1ConcentrationUnit } from "./bsm1-units.js";
import { componentFields } from "./document.js";
import { numeratorOf } from "./composites.js";

/** Concentration units of the project's components, with the benchmark's bases for BSM1. */
export function componentBases(graph) {
  const kinds = graph.metadata?.quantity_kinds;
  const fields = componentFields(graph).filter(f=>!isIntensive(f));
  let aliases;
  try {
    aliases = basisAliases(fields, kinds);
  } catch {
    aliases = basisAliases([], kinds);
  }
  const bsm1 = graph.metadata?.template_source === "bsm1_open_flow";
  const units = new Map(fields.map((f) => [f.key, bsm1 ? bsm1ConcentrationUnit(f.key) : f.unit]));
  const numerators = new Map(fields.map((f) => [f.key, numeratorOf(units.get(f.key), bsm1 ? "" : (f.basis_key ?? f.basis ?? ""), aliases)]));
  return { aliases, units, numerator: (k) => (numerators.has(k) ? numerators.get(k) : undefined) };
}

/** Ready-made composites: one sum per shared basis, and the benchmark's nitrogen totals for BSM1. */
export function compositePresets(graph) {
  const { units, numerator } = componentBases(graph);
  const keys = [...units.keys()];
  const groups = new Map();
  for (const k of keys) {
    const n = numerator(k);
    if (!n || /^(mass:mass|amount:amount)$/.test(n)) continue;
    (groups.get(n) ?? groups.set(n, []).get(n)).push(k);
  }
  const presets = [];
  for (const [n, members] of groups) {
    if (members.length < 2) continue;
    const basis = n.split(":")[1];
    presets.push({ id: ("sum_" + basis).replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32), label: basis + " 合计", unit: units.get(members[0]), terms: members.map((component) => ({ component, coefficient: 1 })) });
  }
  if (graph.metadata?.template_source === "bsm1_open_flow" && ["S_NO", "S_NH", "S_ND", "X_ND", "X_BH", "X_BA", "X_P", "X_I"].every((k) => keys.includes(k))) {
    const organic = [
      { component: "S_NH", coefficient: 1 },
      { component: "S_ND", coefficient: 1 },
      { component: "X_ND", coefficient: 1 },
      { component: "X_BH", coefficient: "ixb", unit: "g N/g COD" },
      { component: "X_BA", coefficient: "ixb", unit: "g N/g COD" },
      { component: "X_P", coefficient: "ixp", unit: "g N/g COD" },
      { component: "X_I", coefficient: "ixp", unit: "g N/g COD" },
    ];
    presets.push({ id: "TKN", label: "凯氏氮 TKN", unit: "mg N/L", terms: organic });
    presets.push({ id: "TN", label: "总氮 TN", unit: "mg N/L", terms: [{ component: "S_NO", coefficient: 1 }, ...organic] });
  }
  return presets;
}
