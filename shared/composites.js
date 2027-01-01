// Composite quantities: a weighted sum of components read from a run, such as total nitrogen or
// total COD. They live in the editor's ui_state beside zones, so defining one never changes what
// a run computes. Each term converts its component's basis to the composite's with a coefficient:
// a number with an optional unit, or a model parameter at its run value.
// The project's bases and ready-made definitions are in composite-presets.js, which knows the
// BSM1 reporting units; this module stays free of benchmark code for the generic compiler.
import { concentrationNumerator, customMeasure, quantity } from "./udm-units.js";
import { graphLimits } from "./solver-settings.js";

export const compositeLabelMax = 24;
export const compositeTermMax = graphLimits.components;
export const compositesOf = (g) => (Array.isArray(g?.ui_state?.composites) ? g.ui_state.composites : []);
const idPattern = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const parameterPattern = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- Names must reject control characters.
const control = /[\u0000-\u001f\u007f]/;

/**
 * The first structural problem of one definition, or null. With `components` the terms must name
 * existing components (authoring); without, a stored definition may outlive a deleted component
 * and planComposite reports it when read. Units and parameters are checked by planComposite.
 */
export function compositeShapeError(c, components) {
  if (!plain(c) || !Object.keys(c).every((k) => ["id", "label", "unit", "terms"].includes(k))) return "合成量需要 {id, label, unit, terms}";
  if (typeof c.id !== "string" || !idPattern.test(c.id)) return "合成量 ID 须以字母开头，最多 32 个字母、数字或下划线";
  const label = typeof c.label === "string" ? c.label.trim() : "";
  if (!label || label.length > compositeLabelMax || control.test(label)) return c.id + " 的名称须为 1–" + compositeLabelMax + " 字";
  if (typeof c.unit !== "string" || !c.unit.trim() || c.unit.length > 32) return c.id + " 需要浓度单位（最多 32 字）";
  if (!Array.isArray(c.terms) || !c.terms.length || c.terms.length > compositeTermMax) return c.id + " 须包含 1–" + compositeTermMax + " 项";
  const seen = new Set();
  for (const t of c.terms) {
    if (!plain(t) || !Object.keys(t).every((k) => ["component", "coefficient", "unit"].includes(k))) return c.id + " 的每项需要 {component, coefficient, unit?}";
    if (typeof t.component !== "string" || !t.component || (components && !components.includes(t.component))) return c.id + " 引用了不存在的组分 " + t.component;
    if (seen.has(t.component)) return c.id + " 重复列出了 " + t.component;
    seen.add(t.component);
    if (!(typeof t.coefficient === "number" ? Number.isFinite(t.coefficient) : typeof t.coefficient === "string" && parameterPattern.test(t.coefficient)))
      return c.id + " · " + t.component + " 的系数须为有限数值或参数名";
    if (t.unit !== undefined && (typeof t.unit !== "string" || !t.unit.trim() || t.unit.length > 32)) return c.id + " · " + t.component + " 的系数单位最多 32 字";
  }
  return null;
}

/** The concentration numerator of a unit: "mass:N", "amount:P", "custom:energy"… or null. */
export function numeratorOf(unit, basis, aliases) {
  const custom = customMeasure(unit, aliases);
  return custom ? "custom:" + custom.kind.key : concentrationNumerator(unit, basis, aliases);
}
const same = (dims, want) => {
  const a = Object.entries(dims).filter(([, p]) => p),
    b = Object.entries(want).filter(([, p]) => p);
  return a.length === b.length && b.every(([k, p]) => dims[k] === p);
};
const basisName = (key) => {
  const [family, basis] = key.split(":");
  return basis === family ? (family === "mass" ? "未注基准的质量" : "未注基准的物质的量") : basis;
};

/**
 * Checks a definition against the components' bases and the parameters' units.
 *   numerator(component) → numeratorOf its concentration unit; undefined for a component that is gone
 *   parameter(name) → {unit?} when the model declares it, else null
 * Returns {target, terms:[{component, coefficient, scale}], errors}. A parameter coefficient is
 * taken at its run value, which the compiler has already scaled to base units, so its scale is 1.
 */
export function planComposite(c, { numerator, parameter, aliases }) {
  const errors = [];
  const target = numeratorOf(c.unit, "", aliases);
  if (!target) return { target: null, terms: [], errors: ["「" + c.unit + "」不是浓度单位，例如 mg N/L 或 mol P/m³"] };
  const terms = [];
  for (const t of c.terms) {
    const from = numerator(t.component);
    if (from === undefined) {
      errors.push("组分 " + t.component + " 已不在项目中");
      continue;
    }
    if (!from) {
      errors.push(t.component + " 的单位无法识别为浓度");
      continue;
    }
    const isParameter = typeof t.coefficient === "string";
    const declared = isParameter ? parameter(t.coefficient) : undefined;
    if (isParameter && declared === null) {
      errors.push(t.component + " 的系数 " + t.coefficient + " 不是模型参数");
      continue;
    }
    const unit = t.unit ?? declared?.unit ?? "1";
    const q = quantity(unit, "", aliases);
    if (!q) {
      errors.push(t.component + " 的系数单位「" + unit + "」无法识别");
      continue;
    }
    // coefficient × component basis = composite basis.
    const want = from === target ? {} : { [target]: 1, [from]: -1 };
    if (!same(q.dims, want)) {
      errors.push(
        from === target
          ? t.component + " 与合成量同为 " + basisName(target) + " 基准，系数应无量纲"
          : t.component + " 是 " + basisName(from) + " 基准，系数单位须把它换成 " + basisName(target) + "，例如 g " + basisName(target) + "/g " + basisName(from),
      );
      continue;
    }
    if (isParameter && t.unit && declared?.unit) {
      const d = quantity(declared.unit, "", aliases);
      if (!d || !same(d.dims, q.dims)) {
        errors.push(t.coefficient + " 在模型中的单位是「" + declared.unit + "」，与填写的「" + t.unit + "」不一致");
        continue;
      }
    }
    terms.push({ component: t.component, coefficient: t.coefficient, scale: isParameter ? 1 : q.scale });
  }
  return { target, terms, errors };
}

/** A readable formula: S_NO + ixb·X_BH + 0.5·X_S. */
export function compositeFormula(c) {
  return c.terms
    .map((t) => (t.coefficient === 1 ? "" : (typeof t.coefficient === "number" ? String(t.coefficient) : t.coefficient) + "·") + t.component)
    .join(" + ")
    .replace(/\+ -/g, "− ");
}
