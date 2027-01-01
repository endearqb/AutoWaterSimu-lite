"""Frozen temperature and water-age columns. All arithmetic uses kelvin or hours."""
from dataclasses import dataclass
import math

import numpy as np


@dataclass(frozen=True)
class Intensive:
    unit: str
    offset: float
    minimum: float
    maximum: float
    source: float

    def outside(self, values):
        return (~np.isfinite(values) | (values < self.minimum + self.offset)
                | (values > self.maximum + self.offset))


def _number(x):
    return type(x) in (int, float) and math.isfinite(x)


def _read(field, unit, authored):
    quantity, display = field.get("quantity"), field.get("unit")
    heat = quantity == "temperature"
    offset = 273.15 if display == "°C" else 0.
    source = 0. if heat else 1.
    if (field.get("quantity_class") != "intensive" or display != authored
            or (heat and (display not in ("°C", "K") or unit != "K"))
            or (not heat and (quantity != "water_age" or display != "h" or unit != "h"))
            or field.get("conversion") != dict(scale=1, offset=offset)
            or not all(_number(v) for v in field["conversion"].values())
            or not _number(field.get("source_per_h")) or field["source_per_h"] != source
            or set(field) - {"quantity_class", "quantity", "unit", "range", "mixing_weight", "specific_heat",
                             "conversion", "source_per_h"}):
        raise ValueError("强度量的种类、冻结单位、换算或源项不符")
    bounds = field.get("range", {"min": -offset})
    if (not isinstance(bounds, dict) or not bounds or set(bounds) - {"min", "max"}
            or any(not _number(x) or x < -offset for x in bounds.values())
            or bounds.get("min", -offset) > bounds.get("max", math.inf)):
        raise ValueError("强度量的允许范围无效")
    if heat and field.get("mixing_weight") == "specific_heat":
        cp = field.get("specific_heat")
        if (not isinstance(cp, dict) or set(cp) != {"value", "unit", "source"}
                or not _number(cp["value"]) or cp["value"] <= 0 or cp["unit"] not in ("J/(kg·K)", "kJ/(kg·K)")
                or not isinstance(cp["source"], str) or not cp["source"].strip() or len(cp["source"]) > 240):
            raise ValueError("统一比热需为有来源和单位的正数")
    elif field.get("mixing_weight") != "flow" or "specific_heat" in field:
        raise ValueError("强度量混合权重无效")
    return Intensive(display, offset, bounds.get("min", -offset), bounds.get("max", math.inf), source)


def declarations(p, names):
    schema = p["component_schema"]
    if p["schema_version"] == "simulation_input.v1":
        if "quantity_classes" in schema:
            raise ValueError("强度量需要 simulation_input.v2")
        return {}
    fields = schema.get("quantity_classes")
    if (not isinstance(fields, dict) or not fields or set(fields) - set(names)
            or not all(isinstance(f, dict) for f in fields.values())
            or any(set(schema.get(k, {})) != set(names) for k in ("units", "authored_units"))
            or not isinstance(schema.get("flux_units"), dict)
            or set(schema["flux_units"]) != set(names) - set(fields)
            or any(not isinstance(v, str) or not v for v in schema["flux_units"].values())
            or p["job_type"] not in ("simulation.material_balance.v1", "simulation.udm.v1")
            or any(n["node_type"] not in ("input", "output", "tank", "udm", "hydraulic_delay") for n in p["nodes"])
            or p.get("transfer_edges") or p.get("settlers")):
        raise ValueError("不完整或不支持的强度量合同")
    for group in p.get("formula_transfers", []):
        if (set(fields).intersection(group["flux_g_h"])
                or any(set(fields).intersection(b["weights"]) for b in group["bindings"].values())):
            raise ValueError("强度量不能绑定物料传质")
    return {names.index(k): _read(f, schema["units"][k], schema["authored_units"][k]) for k, f in fields.items()}


def mix_outlets(m, result):
    # A hydraulic outlet has no residence time. No-flow points have no effluent
    # reading and retain the prescribed boundary state for snapshot continuity.
    for row, kind in enumerate(m.node_types):
        edges = np.flatnonzero(m.dst == row)
        if kind != "output" or not edges.size:
            continue
        for t, state in zip(result.times, result.state):
            weights = m.hydraulic_flows(state, t)[edges]
            total = weights.sum()
            if total > 0:
                # Referencing the first wet stream preserves an exactly uniform
                # temperature (including values right at the declared limits).
                for j in m.intensive:
                    values = state[m.src[edges], j]
                    ref = values[int(np.argmax(weights))]
                    state[row, j] = ref + weights @ (values-ref) / total
