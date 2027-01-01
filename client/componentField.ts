export type QuantityClass = {
  quantity_class?: "intensive" | "extensive";
  quantity?: "temperature" | "water_age";
  range?: { min?: number; max?: number };
  mixing_weight?: "flow" | "specific_heat";
  specific_heat?: { value: number; unit: string; source: string };
};
export type ComponentField = QuantityClass & {
  key: string; label: string; unit: string; basis: string; basis_key?: string;
};

export function classLabel(f: QuantityClass) {
  if (f.quantity_class !== "intensive") return "";
  const cp = f.specific_heat;
  const limits = [f.range?.min != null && "≥ " + f.range.min, f.range?.max != null && "≤ " + f.range.max];
  return [f.quantity === "temperature" ? "水温" : "水龄 +1 h/h", ...limits,
    cp ? "统一比热 " + cp.value + " " + cp.unit + "（" + cp.source + "）" : "按流量混合",
    "不计入物料"].filter(Boolean).join(" · ");
}
