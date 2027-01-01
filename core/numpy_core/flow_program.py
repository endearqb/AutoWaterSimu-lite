"""Frozen affine edge flows and piecewise-linear boundary concentrations."""
import re
import numpy as np


class FlowProgram:
    def __init__(self, spec, model, edges, schema):
        if set(spec) != {"inlets", "edges"} or len(spec["edges"]) != len(edges) or not edges:
            raise ValueError("冻结水力表与原图边数不符")
        self.inlets = spec["inlets"]
        ids = [n["node_id"] for n in self.inlets]
        if len(set(ids)) != len(ids):
            raise ValueError("冻结进水 ID 重复")
        self.base = np.array([n["flow_rate"] for n in self.inlets], dtype=float)
        if not np.isfinite(self.base).all() or (self.base < 0).any():
            raise ValueError("冻结的进水流量无效")
        self.series = []
        checks = {0., model.hours}
        self.max_step = np.inf
        for i, n in enumerate(self.inlets):
            row = model.node_ids.index(n["node_id"])
            if model.node_types[row] != "input" or set(n) - {"node_id", "flow_rate", "forcing"}:
                raise ValueError("冻结进水端点无效")
            if "forcing" not in n:
                continue
            s = n["forcing"]
            names = s["columns"]
            times, data = np.array(s["times_h"], dtype=float), np.array(s["values"], dtype=float)
            if (s["interpolation"] != "linear" or len(set(names)) != len(names) or set(names) != {"flow", *model.names}
                    or len(s["units"]) != len(names) or not re.fullmatch("[0-9a-f]{64}", s["source"]["sha256"])
                    or times.ndim != 1 or not 2 <= len(times) <= 20001 or data.shape != (len(times), len(names))
                    or not np.isfinite(times).all() or not np.isfinite(data).all() or np.any(data < 0)
                    or times[0] != 0 or times[-1] < model.hours or np.any(np.diff(times) <= 0)):
                raise ValueError(f"{n['node_id']} 冻结的进水列、时间覆盖或数值有误")
            for key, unit in zip(names, s["units"]):
                expected = "m³/h" if key == "flow" else schema.get("units", {}).get(key, schema["unit"])
                if unit != expected:
                    raise ValueError(f"{n['node_id']}.{key} 冻结进水单位不符")
            q = data[:, names.index("flow")]
            if self.base[i] != q[0]:
                raise ValueError(f"{n['node_id']} 首点与冻结流量不同")
            concentrations = data[:, [names.index(k) for k in model.names]]
            for col, field in model.intensive.items():
                if (field.outside(concentrations[:, col]).any()
                        or concentrations[0, col] != model.initial[row, col]):
                    raise ValueError(f"{n['node_id']}.{model.names[col]} 进水超出范围或与首点不符（{field.unit}）")
            self.series.append((i, row, times, q, concentrations))
            checks.update(times[times <= model.hours])
            self.max_step = min(self.max_step, np.min(np.diff(times)))
        records = spec["edges"]
        self.offset = np.array([e["offset"] for e in records], dtype=float)
        self.coeff = np.array([e["coefficients"] for e in records], dtype=float)
        if (self.coeff.shape != (len(edges), len(ids)) or not np.isfinite(self.coeff).all()
                or not np.isfinite(self.offset).all()):
            raise ValueError("冻结的流量系数无效")
        followed, balance = [], []
        for j, (compiled, edge) in enumerate(zip(records, edges)):
            if compiled["edge_id"] != edge["edge_id"]:
                raise ValueError("冻结系数与水力边顺序不符")
            rule = compiled["rule"]
            if rule == "balance":
                balance.append(j)
            elif rule == "inlet":
                i = ids.index(edge["source_node_id"])
                if self.offset[j] != 0 or not np.array_equal(self.coeff[j], np.arange(len(ids)) == i):
                    raise ValueError("跟随进水的流量系数无效")
                followed.append(i)
            elif rule != "fixed" or np.any(self.coeff[j] != 0):
                raise ValueError("固定流量系数或规则无效")
        if sorted(followed) != list(range(len(ids))):
            raise ValueError("每个冻结进水需要一条跟随边")
        for name in ids:
            if sum(e["source_node_id"] == name for e in edges) != 1:
                raise ValueError(f"{name} 进水必须有唯一出边")
        if balance:
            incidence = np.zeros((len(model.node_ids), len(balance)))
            incidence[model.dst[balance], np.arange(len(balance))] += 1
            incidence[model.src[balance], np.arange(len(balance))] -= 1
            internal = incidence[model.constant_volume]
            if internal.size == 0 or np.linalg.matrix_rank(internal) != len(balance):
                raise ValueError("冻结的水量平衡方程欠定")
        self.knots = np.array(sorted(checks))
        for t in self.knots:
            q = self.at(t)
            if not np.isfinite(q).all() or np.any(q < 0):
                raise ValueError(f"{t} h 存在无效边流量")
            net = model.net_flow(q)
            incoming = np.bincount(model.dst, q, minlength=len(model.node_ids))
            if np.any((np.abs(net) > 1e-9*np.maximum(1, incoming)) & model.constant_volume):
                raise ValueError(f"{t} h 水量平衡不成立")
        if not np.allclose(model.q, self.at(0), atol=1e-12, rtol=1e-12):
            raise ValueError("水力边首点与冻结的流量不符")

    def at(self, time, concentrations=None):
        inflows = self.base.copy()
        for i, node, times, q, values in self.series:
            k = int(np.clip(np.searchsorted(times, time, side="right") - 1, 0, len(times)-2))
            weight = np.clip((time-times[k])/(times[k+1]-times[k]), 0., 1.)
            inflows[i] = q[k] + weight*(q[k+1]-q[k])
            if concentrations is not None:
                concentrations[node] = values[k] + weight*(values[k+1]-values[k])
        return self.offset + self.coeff @ inflows
