import { quantityRegistry } from "./quantity-kinds.js";

// Canonical numerical quantities use grams, moles, cubic metres and hours.
// Keep days distinct until the declared conversion is applied.
const clean = value => String(value ?? "").normalize("NFKC").replaceAll("−", "-").replace(/[·⋅×]/g, "*").replace(/\s+/g, "");
export const basisKey = (value, aliases) => aliases?.get(clean(value)) ?? clean(value);
export const stableBasisKey = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_+-]{0,63}$/.test(value);
// An older component can declare its reporting basis entirely in the unit.
export function reportingBasis({key, unit, basis}) {
  return clean(basis) ? basis : projectConcentration({key,unit}).basis ?? "";
}
export function basisAliases(fields, quantityKinds) {
  const aliases = new Map();
  aliases.registry = quantityRegistry(quantityKinds);
  for (const f of fields) {
    if (f.basis_key === undefined) continue;
    const kind = customMeasure(f.unit, aliases)?.kind;
    if (kind) {
      if (f.basis_key !== kind.key) throw Error(f.key + " 的稳定键须与计量种类 " + kind.key + " 一致");
      continue;
    }
    const label = clean(reportingBasis(f)), key = f.basis_key;
    if (!stableBasisKey(key) || !label)
      throw Error(f.key + " 的稳定基准键需要英文标识和基准名称");
    for (const spelling of [label, key]) {
      if (aliases.has(spelling) && aliases.get(spelling) !== key) throw Error("计量基准映射冲突 · " + spelling);
      aliases.set(spelling, key);
    }
  }
  return aliases;
}

// Bind a reporting qualifier to the numerator before tokenizing the unit.
// Keep the user's spelling in the document and in labels derived from it.
function numeratorNotation(unit) {
  const text = String(unit ?? "").trim();
  const parts = text.split(/\s+as\s+/i);
  if (parts.length === 1) return text;
  const [value, basis] = parts;
  const match = /^(mg|g|mmol|mol)(\/.+)$/.exec(clean(value));
  if (parts.length !== 2 || !match || /\s/.test(basis) || !/^\p{L}[\p{L}\p{N}_+-]*$/u.test(clean(basis))) return "";
  return match[1] + " " + basis + match[2];
}

function factor(token, basis, aliases) {
  if (token === "1" || token === "-") return [null, 1];
  if (token === "h" || token === "d") return [token, 1];
  if (token === "L" || token === "m3") return ["volume", token === "L" ? 0.001 : 1];
  const custom = aliases?.registry?.units.get(token);
  if (custom) return ["custom:" + custom.kind.key, custom.factor];
  const mass = /^(mg|g)(\p{L}[\p{L}\p{N}_+-]*)?$/u.exec(token);
  if (mass) return ["mass:" + (mass[2] ? basisKey(mass[2], aliases) : (basis ?? "mass")), mass[1] === "mg" ? 0.001 : 1];
  const amount = /^(mmol|mol)(\p{L}[\p{L}\p{N}_+-]*)?$/u.exec(token);
  if (amount) return ["amount:" + (amount[2] ? basisKey(amount[2], aliases) : (basis ?? "amount")), amount[1] === "mmol" ? 0.001 : 1];
  return null;
}
function parseQuantity(unit, basis, aliases) {
  const text = clean(numeratorNotation(unit));
  if (!text || !/^[^()/]+(?:\/(?:[^()/]+|\([^()/]+\)))*$/.test(text)) return null;
  const dims = {};
  let scale = 1;
  for (const [i, group] of text.split("/").entries()) {
    const power = i === 0 ? 1 : -1;
    for (const token of group.replace(/[()]/g, "").split("*")) {
      const atom = factor(token, basis, aliases);
      if (!atom) return null;
      const [key, multiplier] = atom;
      if (key) {
        dims[key] = (dims[key] ?? 0) + power;
        if (!dims[key]) delete dims[key];
      }
      scale *= multiplier ** power;
    }
  }
  return Number.isFinite(scale) && scale > 0 ? { dims, scale } : null;
}
export function quantity(unit, basis = "", aliases) {
  return parseQuantity(unit, basisKey(basis, aliases) || undefined, aliases);
}
export function effectiveParameter(p, mode, aliases) {
  const u = quantity(p.unit, "", aliases);
  if (!u || p.default_value == null) return null;
  const timeFactor = mode === "compile_to_hours" ? 24 ** (u.dims.d ?? 0) : 1;
  return (p.override ?? p.default_value) * u.scale * timeFactor;
}
// Parameters in a frozen reaction are evaluated in these units after scaling.
export function parameterRuntimeUnit(unit, mode, aliases) {
  const q = quantity(unit,"",aliases);
  if (!q) return null;
  const dims = {...q.dims};
  if (mode === "compile_to_hours" && dims.d) {
    dims.h = (dims.h ?? 0) + dims.d;
    delete dims.d;
  }
  const numerator = [], denominator = [];
  for (const [key, power] of Object.entries(dims)) {
    const [family, basis] = key.split(":");
    let name = key;
    if (family === "custom") name = aliases.registry.kinds.get(basis).base_unit;
    else if (family === "volume") name = "m³";
    else if (family === "mass" || family === "amount") name = (family === "mass" ? "g" : "mol") + (basis === family ? "" : " " + basis);
    const terms = power > 0 ? numerator : denominator;
    for (let i=0; i<Math.abs(power); i++) terms.push(name);
  }
  const top = numerator.join("*") || "1";
  return denominator.length > 1 ? top + "/(" + denominator.join("*") + ")" : denominator.length ? top + "/" + denominator[0] : top;
}
function concentrationKey(q) {
  if (!q || q.dims.volume !== -1 || Object.keys(q.dims).length !== 2) return null;
  return Object.keys(q.dims).find(k => (k.startsWith("custom:") || (q.scale === 1 && /^(mass|amount):/.test(k))) && q.dims[k] === 1) ?? null;
}
export function concentrationNumerator(unit, basis = "", aliases) {
  return concentrationKey(quantity(unit, basis, aliases));
}
// An empty fallback preserves the difference between bare mg/L and an explicit reporting basis.
export function projectConcentration({key, unit, basis, basis_key}, {allowUnspecifiedBasis = false, aliases} = {}) {
  const declared = basisKey(basis_key ?? basis, aliases);
  const parsed = parseQuantity(unit, declared, aliases);
  const native = customMeasure(unit, aliases);
  const numerator = native ? "custom:" + native.kind.key : concentrationKey(parsed);
  const label = key + " 的项目单位「" + unit + "」";
  if (!numerator) return {field:"unit", message: parsed ? label + "须为与 g/m³ 或 mol/m³ 数值等值的浓度" : "无法识别" + label};
  const separator = numerator.indexOf(":");
  const actual = numerator.slice(separator + 1);
  if (numerator.startsWith("custom:")) {
    const kind = aliases.registry.kinds.get(actual);
    if ((basis_key && basis_key !== actual) || (clean(basis) && clean(basis) !== actual && clean(basis) !== clean(kind.label)))
      return {field:"basis", message:label + "属于项目计量种类「" + kind.label + "」"};
    return {kind:"custom", basis:actual, scale:parsed.scale, extensive:native.extensive};
  }
  if (declared && actual !== declared)
    return {field:"basis", message:label + "与项目计量基准「" + basis + "」不一致"};
  if (!actual && !allowUnspecifiedBasis)
    return {field:"basis", message:label + "缺少计量基准，请在 basis 填写报告基准或在单位中注明"};
  return {kind:numerator.slice(0, separator), basis:actual};
}
export function rateUnitPreview(field, aliases) {
  const q = projectConcentration(field, {aliases});
  if (q.field) return q;
  if (q.kind === "custom") return {unit:aliases.registry.kinds.get(q.basis).base_unit + (q.extensive ? "/h" : "/(m³*h)")};
  const unit = (q.kind === "mass" ? "mg " : "mmol ") + q.basis + "/(L*h)";
  const rate = quantity(unit, "", aliases);
  if (rate?.dims[q.kind + ":" + q.basis] !== 1 || rate.dims.volume !== -1 || rate.dims.h !== -1 || rate.scale !== 1)
    return {field:"basis", message:field.key + " 的基准无法用于显式速率单位，请填写稳定基准键"};
  return {unit};
}
export function isConcentrationUnit(unit, aliases) {
  return concentrationNumerator(unit, "", aliases) !== null;
}
export function equivalentQuantity(a, b, basis = "", aliases) {
  const left = quantity(a, basis, aliases), right = quantity(b, basis, aliases);
  return !!left && !!right && left.scale === right.scale &&
    Object.keys(left.dims).length === Object.keys(right.dims).length &&
    Object.entries(left.dims).every(([key, power]) => right.dims[key] === power);
}
export function molarConcentration(unit) {
  return Object.keys(quantity(unit)?.dims ?? {}).some(k => k.startsWith("amount:"));
}

export function loadUnit(concentration) {
  const numerator = concentrationNumerator(concentration);
  if (!numerator) return concentration;
  if (numerator.startsWith("amount:")) return "mol/h";
  const basis = numerator.slice("mass:".length);
  const inline = /^m?g([^*/／]*)[/／]/.exec(numeratorNotation(concentration))?.[1].trimEnd();
  if (inline && basisKey(inline) === basis) return "kg" + inline + "/h";
  return basis === "mass" ? "kg/h" : "kg " + basis + "/h";
}

// The worker stores custom states in base units per m³ and transfer rates in
// base units per hour. Both compilation and reporting resolve this descriptor.
export function customMeasure(unit, aliases) {
  if (!aliases?.registry?.kinds.size) return null;
  const q = quantity(unit, "", aliases);
  if (!q) return null;
  const key = Object.keys(q.dims).find(k => k.startsWith("custom:") && q.dims[k] === 1);
  const extensive = Object.keys(q.dims).length === 1;
  if (!key || (!extensive && concentrationKey(q) !== key)) return null;
  const kind = aliases.registry.kinds.get(key.slice(7));
  const display = kind.report_unit ?? kind.base_unit;
  return {kind, display, extensive, reportFactor:aliases.registry.units.get(clean(display)).factor,
    scale:q.scale, solverUnit:kind.base_unit + "/m³"};
}


// Convert an inventory to a density (or vice versa) using the node's volume.
export function customConversion(from, to, aliases, volume) {
  const source = customMeasure(from, aliases), target = customMeasure(to, aliases);
  if (!source || !target || source.kind.key !== target.kind.key) return null;
  const exponent = Number(target.extensive) - Number(source.extensive);
  if (exponent && !(Number.isFinite(volume) && volume > 0)) return null;
  const factor = source.scale / target.scale * (exponent ? volume ** exponent : 1);
  return Number.isFinite(factor) && factor > 0 ? factor : null;
}
