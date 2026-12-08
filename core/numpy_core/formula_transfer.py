"""共享一组表达式的传质边。变量绑定与逐组分质量通量由 JSON 声明。"""
import operator

import numpy as np
from .udm import FUNCTIONS, definitions, expression


class FormulaTransfer:
    def __init__(self, spec, model):
        edges = spec["edges"]
        if not edges:
            raise ValueError("传质边组不能为空")
        self.src = np.array([model.node_ids.index(e["source_node_id"]) for e in edges])
        self.dst = np.array([model.node_ids.index(e["target_node_id"]) for e in edges])
        types = np.asarray(model.node_types)
        if spec.get("boundary_exchange") == "fixed_reservoir":
            valid = ((types[self.src] == "input") & ~model.boundary[self.dst]) | (
                ~model.boundary[self.src] & (types[self.dst] == "output"))
            if not valid.all():
                raise ValueError("定值边界仅支持输入到内部节点或内部节点到输出")
        elif "boundary_exchange" in spec or (self.src == self.dst).any() or model.boundary[np.r_[self.src,self.dst]].any():
            raise ValueError("传质边须连接不同的内部节点")
        self.constants = dict(spec["parameters"])
        for name in spec.get("edge_parameters", []):
            if name in self.constants:
                raise ValueError(f"重复参数 {name}")
            self.constants[name] = np.array([e["parameters"][name] for e in edges], dtype=float)
        if any(not np.isfinite(v).all() for v in self.constants.values()):
            raise ValueError("传质参数必须有限")
        self.group_id = spec.get("group_id", edges[0]["edge_id"])
        reserved = set(FUNCTIONS) | {"pi", "e"}
        if reserved.intersection(self.constants) or reserved.intersection(spec["bindings"]):
            raise ValueError("参数或绑定变量使用了保留符号")
        self.inputs = []
        names = set(self.constants)
        for key, binding in spec["bindings"].items():
            if key in names:
                raise ValueError(f"重复变量 {key}")
            names.add(key)
            role = binding["at"]
            rows = self.src if role == "source" else self.dst if role == "target" else model.node_ids.index(role)
            weights = np.zeros(len(model.names))
            for component, factor in binding["weights"].items():
                weights[model.names.index(component)] = factor
            if not np.isfinite(weights).all():
                raise ValueError("组分权重必须有限")
            self.inputs.append((key, rows, weights))
        self.terms, names = definitions(spec.get("definitions", []), names, operator.truediv)
        self.outputs = [(model.names.index(k), expression(v, names, operator.truediv))
                        for k, v in spec["flux_g_h"].items()]
        if not self.outputs:
            raise ValueError("至少声明一项组分质量通量")

    def fluxes(self, c):
        """Return each component and its signed source-to-target rates in g/h."""
        env = self.constants.copy()
        for name, rows, weights in self.inputs:
            env[name] = c[rows] @ weights
        for name, fn in self.terms:
            env[name] = fn(env)
        for col, fn in self.outputs:
            flux = fn(env)
            flux = np.broadcast_to(flux, self.src.shape)
            if not np.isfinite(flux).all():
                raise ValueError("传质公式产生非有限通量")
            yield col, flux

    def apply(self, c, dm):
        for col, flux in self.fluxes(c):
            np.add.at(dm[:, col], self.src, -flux)
            np.add.at(dm[:, col], self.dst, flux)
