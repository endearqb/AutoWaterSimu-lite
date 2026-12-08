// Turning stored values into what an engineer reads: numbers to five significant digits,
// formulas with real operators, solver keys as names, hashes shortened.

const sup: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
const power = (e: number) => "10" + [...String(e)].map((c) => sup[c] ?? c).join("");

/** Five significant digits; very small or large magnitudes as a × 10ⁿ. `full` is set when digits were dropped. */
export function num(v: unknown): { text: string; full?: string } {
  if (typeof v !== "number" || !Number.isFinite(v)) return { text: v == null || v === "" ? "未填写" : String(v) };
  const a = Math.abs(v);
  if (a && (a < 1e-3 || a >= 1e6)) {
    const [m, e] = v.toExponential(3).split("e");
    return { text: (+m === 1 ? "" : +m + " × ") + power(+e), full: String(v) };
  }
  const text = String(+v.toPrecision(5));
  return text === String(v) ? { text } : { text, full: String(v) };
}
export const numText = (v: unknown) => num(v).text;

/** A formula as people write it: ×, spaced operators, powers of ten, and no divide-by-zero guards. */
export function prettyExpr(expr: string) {
  return expr
    .replace(/max\(\s*([A-Za-z_][\w]*)\s*,\s*1e-(\d+)\s*\)/g, (m, x, e) => (+e >= 12 ? x : m))
    .replace(/(\d(?:\.\d+)?)e(-?\d+)/gi, (_m, a, e) => (+a === 1 ? "" : a + " × ") + power(+e))
    .replace(/\s*\*\s*/g, " × ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/([\w)])\s*([+-])\s*(?=[\w(])/g, "$1 $2 ")
    .replace(/\s*(<=|>=|==|<|>)\s*/g, (_m, op) => " " + ({ "<=": "≤", ">=": "≥" }[op as string] ?? op) + " ")
    .replace(/,\s*/g, ", ");
}

export const solverNames: Record<string, string> = { scipy_solver: "兼容设置", bdf_sparse: "稀疏 BDF", lsoda: "LSODA" };
export const settingNames: Record<string, string> = {
  hours: "计算时长", steps_per_hour: "保存频率", solver_method: "求解器", tolerance: "积分容差", max_step_h: "内部最大步长",
};
/** A run setting's value with its unit folded in, e.g. 每小时 4 次. */
export function settingValue(key: string, v: unknown): { text: string; unit?: string; full?: string } {
  if (v == null) return { text: key === "max_step_h" ? "自动" : "未填写" };
  if (key === "solver_method") return { text: solverNames[String(v)] ?? String(v) };
  if (key === "steps_per_hour" && typeof v === "number")
    return v >= 1 ? { text: "每小时 " + numText(v) + " 次" } : { text: "每 " + numText(1 / v) + " 小时 1 次" };
  if (key === "hours" || key === "max_step_h") return { ...num(v), unit: "h" };
  return num(v);
}

/** A saving interval in words: 每 15 分钟. */
export function interval(stepsPerHour: number) {
  if (!(stepsPerHour > 0)) return "";
  const minutes = 60 / stepsPerHour;
  if (Number.isInteger(minutes) && minutes < 60) return "每 " + minutes + " 分钟";
  if (stepsPerHour <= 1) return "每 " + numText(1 / stepsPerHour) + " 小时";
  return "每小时 " + numText(stepsPerHour) + " 次";
}

export const short = (hash: string, n = 8) => (hash.length > n + 1 ? hash.slice(0, n) + "…" : hash);
