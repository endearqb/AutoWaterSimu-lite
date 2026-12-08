// A factor is the number of base units in one named unit. Project definitions
// describe additive quantities. Cross-kind yields belong in typed UDM equations.
const symbol = /^[\p{L}\p{Sc}][\p{L}\p{N}\p{Sc}_-]{0,31}$/u;
const builtin = /^(?:h|d|L|m3|mg|g|mmol|mol)$/;
const normalized = s => s.normalize("NFKC");
const named = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max && s === s.trim() && !/[\p{C}]/u.test(s);
const record = (x, keys) => x && typeof x === "object" && !Array.isArray(x) && Object.keys(x).every(k => keys.includes(k));

export function quantityRegistry(rows = []) {
  const units = new Map(), kinds = new Map();
  if (!Array.isArray(rows) || rows.length > 32) throw Error("项目计量种类须为最多 32 项的列表");
  function register(unit, factor, kind) {
    if (!named(unit, 32) || !symbol.test(normalized(unit)) || builtin.test(normalized(unit)))
      throw Error("单位符号无效或与内置单位重名 · " + unit);
    const token = normalized(unit);
    if (units.has(token)) throw Error("同一项目内单位符号须唯一 · " + unit);
    units.set(token, {kind, factor});
  }
  for (const row of rows) {
    if (!record(row, ["key","label","base_unit","report_unit","units"]) ||
        !named(row.key,64) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(row.key) || !named(row.label,80) ||
        kinds.has(row.key) || !Array.isArray(row.units) || row.units.length > 32)
      throw Error("计量种类需要唯一的英文键、名称、基准单位和最多 32 条换算规则");
    kinds.set(row.key, row);
    register(row.base_unit, 1, row);
    for (const u of row.units) {
      if (!record(u, ["symbol","factor","source"]) || !Number.isFinite(u.factor) || u.factor <= 0 || !named(u.source,240))
        throw Error(row.label + " 的换算规则需要有限正倍率和来源");
      register(u.symbol, u.factor, row);
    }
    const display = row.report_unit ?? row.base_unit;
    if (typeof display !== "string" || units.get(normalized(display))?.kind !== row)
      throw Error(row.label + " 的报表单位尚未在该种类登记");
  }
  return {kinds, units};
}
