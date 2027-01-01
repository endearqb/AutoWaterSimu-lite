// A material field has no stored class. This keeps ordinary v1 documents and
// frozen inputs byte-for-byte compatible. Only an explicit declaration opts in.
export const classKeys = ["quantity_class","quantity","range","mixing_weight","specific_heat"];
const record = x => x !== null && typeof x === "object" && !Array.isArray(x);
const only = (x,keys) => record(x) && Object.keys(x).every(k=>keys.includes(k));
export const isIntensive = f => f?.quantity_class === "intensive";
export const temperatureOffset = unit => unit === "°C" ? 273.15 : 0;
export const solverUnit = f => f.quantity === "temperature" ? "K" : "h";
export const lowerLimit = f => f.range?.min ?? -temperatureOffset(f.unit);
// Preserve an inclusive bound exactly when the source value equals that
// bound expressed in its source unit (e.g. 288.25 K = 15.1 °C). No tolerance.
export function convertTemperature(f,value,source) {
  const offset=temperatureOffset(source)-temperatureOffset(f.unit);
  if (!offset) return value;
  if (f.range?.min!==undefined && value===f.range.min-offset) return f.range.min;
  if (f.range?.max!==undefined && value===f.range.max-offset) return f.range.max;
  return value+offset;
}
export function rangeError(f,value) {
  if (Number.isFinite(value) && value >= lowerLimit(f) && (f.range?.max === undefined || value <= f.range.max)) return null;
  const range = f.range?.max === undefined ? "≥ "+lowerLimit(f) : lowerLimit(f)+"–"+f.range.max;
  return (f.key ?? "")+" 需为 "+range+" "+f.unit+"，收到 "+value;
}
export function classError(f) {
  if (f.quantity_class === undefined || f.quantity_class === "extensive")
    return classKeys.slice(1).some(k=>f[k]!==undefined) ? "仅强度量可登记物理量、范围和混合权重" : null;
  if (!isIntensive(f)) return "quantity_class 取 extensive 或 intensive";
  if ((f.basis!==undefined && f.basis!=="") || f.basis_key!==undefined) return "强度量不填物料基准";
  if (f.quantity==="temperature") {
    if (!["°C","K"].includes(f.unit)) return "温度单位取 °C 或 K";
  } else if (f.quantity!=="water_age" || f.unit!=="h") return "请选择温度 temperature 或水龄 water_age（h）";
  if (f.range!==undefined) {
    const r=f.range;
    if (!only(r,["min","max"]) || !Object.keys(r).length ||
        Object.values(r).some(v=>!Number.isFinite(v) || v < -temperatureOffset(f.unit)) ||
        r.min>r.max) return "允许范围应在物理下限以上且最小值不大于最大值（"+f.unit+"）";
  }
  if (f.mixing_weight==="specific_heat" && f.quantity==="temperature") {
    const c=f.specific_heat;
    if (!only(c,["value","unit","source"]) || !Number.isFinite(c.value) || c.value<=0 ||
        !["J/(kg·K)","kJ/(kg·K)"].includes(c.unit) || typeof c.source!=="string" ||
        !c.source.trim() || c.source.length>240) return "统一比热需给出正数、J/(kg·K) 或 kJ/(kg·K) 及来源";
  } else if ((f.mixing_weight!==undefined && f.mixing_weight!=="flow") || f.specific_heat!==undefined)
    return "按流量混合，只有温度可声明统一比热";
  return null;
}
export function classMap(fields) {
  return Object.fromEntries(fields.filter(isIntensive).map(f=>[f.key,{
    quantity_class:"intensive",quantity:f.quantity,unit:f.unit,mixing_weight:f.mixing_weight ?? "flow",
    ...(f.range && {range:{...f.range}}),...(f.specific_heat && {specific_heat:{...f.specific_heat}}),
  }]));
}
export function validateClasses(schema, fields, fail) {
  const map=schema?.quantity_classes;
  if (map===undefined) return;
  if (!record(map) || !Object.keys(map).length || Object.keys(map).length>fields.length) fail("需要有效的强度量表");
  for (const [key,d] of Object.entries(map)) {
    const field=fields.find(f=>f.key===key);
    if (!field || !only(d,[...classKeys,"unit"]) || !isIntensive(d) || d.unit!==field.unit || !d.mixing_weight)
      fail(key+" 的强度量声明与项目组分表不一致");
    const error=classError({...field,...d});
    if (error) fail(key+" · "+error);
  }
}
export function intensive(schema,key) {
  const map=schema?.quantity_classes;
  return map && Object.hasOwn(map,key) ? map[key] : undefined;
}
export function materialKeys(schema) {
  return schema.components.filter(k=>!intensive(schema,k));
}
export function freezeClasses(classes) {
  return Object.fromEntries(Object.entries(classes).map(([k,f])=>[k,{...structuredClone(f),
    conversion:{scale:1,offset:temperatureOffset(f.unit)},source_per_h:f.quantity==="water_age" ? 1 : 0}]));
}
export function withinSolverRange(f,value) {
  const offset=temperatureOffset(f.unit);
  return Number.isFinite(value) && value>=lowerLimit(f)+offset && (f.range?.max===undefined || value<=f.range.max+offset);
}
export function displayValue(schema,key,value) {
  const f=intensive(schema,key);
  return f?.quantity==="temperature" && Number.isFinite(value) ? convertTemperature(f,value,"K") : value;
}
