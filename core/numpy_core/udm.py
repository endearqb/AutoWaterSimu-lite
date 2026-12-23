"""把 UDM 的节点局部符号、速率式与 Petersen 矩阵编译一次。"""
import ast
import math
import operator
from functools import reduce

import numpy as np


DIVISION_FLOOR = 1e-12


def divide(a, b):
    """同一条规则用于标量速率式和向量化传质。±0 取正下限。"""
    if isinstance(b, np.ndarray):
        b = np.where(np.abs(b) < DIVISION_FLOOR,
                     np.where(b < 0, -DIVISION_FLOOR, DIVISION_FLOOR), b)
    elif abs(b) < DIVISION_FLOOR:
        b = -DIVISION_FLOOR if b < 0 else DIVISION_FLOOR
    return a / b


OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
       ast.Div: divide, ast.Pow: np.power}
FUNCTIONS = {
    "exp": (np.exp, 1, 1), "log": (lambda x: np.log(np.maximum(x, 1e-12)), 1, 1),
    "sqrt": (lambda x: np.sqrt(np.maximum(x, 0)), 1, 1), "pow": (np.power, 2, 2),
    "min": (lambda *x: reduce(np.minimum, x), 1, math.inf), "max": (lambda *x: reduce(np.maximum, x), 1, math.inf),
    "where": (np.where, 3, 3),
    "abs": (np.abs, 1, 1), "clip": (lambda x, lo, hi=None: np.clip(x, lo, hi), 2, 3),
}


def expression(source, symbols, division=divide):
    """只接受数值运算与白名单函数，把 AST 编译为读取变量字典的函数。"""
    def visit(node, depth):
        if depth > 50:
            raise ValueError("UDM 表达式嵌套过深")
        if isinstance(node, ast.Constant) and type(node.value) in (float, int):
            value = float(node.value)
            if not math.isfinite(value):
                raise ValueError("UDM 常数必须有限")
            return lambda env: value
        if isinstance(node, ast.Name):
            if node.id in ("pi", "e"):
                return lambda env: getattr(math, node.id)
            if node.id in symbols:
                return operator.itemgetter(node.id)
        if isinstance(node, ast.BinOp) and type(node.op) in OPS:
            a, b = visit(node.left, depth+1), visit(node.right, depth+1)
            op = division if isinstance(node.op, ast.Div) else OPS[type(node.op)]
            return lambda env: op(a(env), b(env))
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            comparisons = {ast.Lt: operator.lt, ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge}
            if type(node.ops[0]) in comparisons:
                op = comparisons[type(node.ops[0])]
                left, right = visit(node.left, depth+1), visit(node.comparators[0], depth+1)
                return lambda env: op(left(env), right(env))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            val = visit(node.operand, depth+1)
            return val if isinstance(node.op, ast.UAdd) else lambda env: -val(env)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
            if node.func.id in FUNCTIONS:
                fn, low, high = FUNCTIONS[node.func.id]
                if low <= len(node.args) <= high:
                    args = [visit(arg, depth+1) for arg in node.args]
                    return lambda env: fn(*(arg(env) for arg in args))
        raise ValueError(f"不支持的 UDM 表达式或符号: {source!r}")

    if not isinstance(source, str) or not source.strip():
        raise ValueError("UDM 过程需要非空表达式")
    try:
        parsed = ast.parse(source.strip(), mode="eval")
    except SyntaxError as exc:
        raise ValueError(f"UDM 表达式语法错误: {source!r}") from exc
    return visit(parsed.body, 0)


def definitions(rows, symbols, division=divide):
    available = set(symbols)
    compiled = []
    for row in rows:
        name = row["name"]
        if not name.isidentifier() or name in available or name in FUNCTIONS or name in {"e", "pi"}:
            raise ValueError(f"无效或重复的公式变量 {name}")
        compiled.append((name, expression(row["expr"], available, division)))
        available.add(name)
    return compiled, available


FIELDS = ("definitions", "component_names", "parameter_values", "processes", "variable_bindings",
          "inventory_variables", "model_snapshot", "model_id", "model_version", "model_hash")
ALIASES = {"udm" + "".join(k.title() for k in field.split("_")): "udm_"+field for field in FIELDS}
NODE_FIELDS = set(ALIASES) | set(ALIASES.values())


def coefficient_value(source, env):
    return expression(source, env)(env)


class ReactionLayout:
    """Per-pool bindings and coefficient matrix, shared by both reaction evaluators."""
    def __init__(self, row, node, names, coefficient=coefficient_value):
        self.row = row
        self.node_id = node.get("node_id", row)
        node = {ALIASES.get(k, k): v for k, v in node.items()}
        self.local = tuple(node.get("udm_component_names") or names)
        inventory = node.get("udm_inventory_variables", [])
        if not isinstance(inventory, list) or len(set(inventory)) != len(inventory) or set(inventory) - set(self.local):
            raise ValueError("库存变量须对应唯一的局部组分")
        self.inventory = [self.local.index(k) for k in inventory]
        self.params = {k: float(v) for k, v in node.get("udm_parameter_values", {}).items()}
        if not all(map(math.isfinite, self.params.values())):
            raise ValueError("UDM 参数必须有限")
        bindings = {b.get("local_var", b.get("localVar")): b.get("canonical_var", b.get("canonicalVar"))
                    for b in node.get("udm_variable_bindings", [])}
        self.cols = [names.index(bindings.get(k, k)) for k in self.local]
        if len(set(self.cols)) != len(self.cols):
            raise ValueError("UDM 局部变量绑定冲突")
        fixed = {v["name"] for v in node.get("udm_model_snapshot", {}).get("components", [])
                 if str(v.get("is_fixed", v.get("isFixed", False))).lower() in {"true","1","yes","on"}}
        self.fixed = [i for k, i in zip(self.local, self.cols) if k in fixed]
        coefficients = dict.fromkeys(self.local, 0.)
        coefficients.update(self.params)
        self.definition_sources = tuple((d["name"], d["expr"]) for d in node.get("udm_definitions", []))
        processes = node.get("udm_processes", [])
        self.rate_sources = tuple(p.get("rate_expr", p.get("rateExpr")) for p in processes)
        matrix = []
        for process in processes:
            numeric = process.get("stoich", {})
            formulas = process.get("stoich_expr", process.get("stoichExpr", {}))
            if (numeric.keys() | formulas.keys()) - set(self.local):
                raise ValueError("UDM 系数引用了未知组分")
            matrix.append([coefficient(str(formulas[k]), coefficients)
                           if k in formulas and str(formulas[k]).strip() else float(numeric.get(k, 0.))
                           for k in self.local])
        self.matrix = np.array(matrix, dtype=float).reshape(-1, len(self.cols))
        if not np.isfinite(self.matrix).all():
            raise ValueError("UDM 化学计量系数必须有限")


class NodeReaction(ReactionLayout):
    def __init__(self, row, node, names):
        super().__init__(row, node, names)
        rows = ({"name": name, "expr": source} for name, source in self.definition_sources)
        self.definitions, symbols = definitions(rows, set(self.local) | self.params.keys())
        self.rates = [expression(source, symbols) for source in self.rate_sources]

    def _rates(self, c, volumes):
        env = self.params.copy()
        values = c[self.row, self.cols]
        volume = None
        if self.inventory:
            volume = float(volumes[self.row, 0])
            if not math.isfinite(volume) or volume <= 0:
                raise ValueError("库存变量需要当前时刻的正容积")
            values[self.inventory] *= volume
        env.update(zip(self.local, values))
        for name, fn in self.definitions:
            env[name] = fn(env)
        return [fn(env) for fn in self.rates], volume

    def process_changes(self, c, volumes=None):
        """Concentration change of every model component from each process (processes x components)."""
        rates, volume = self._rates(c, volumes)
        parts = self.matrix * np.array(rates, dtype=float).reshape(-1, 1)
        if not np.isfinite(parts).all():
            raise ValueError(f"节点 {self.row} 出现非有限 UDM 反应项")
        if self.inventory:
            parts[:, self.inventory] /= volume
        out = np.zeros((len(self.rates), c.shape[1]))
        out[:, self.cols] = parts
        out[:, self.fixed] = 0
        return out

    def apply(self, c, dc, volumes=None):
        rates, volume = self._rates(c, volumes)
        change = self.matrix.T @ rates
        if not np.isfinite(change).all():
            raise ValueError(f"节点 {self.row} 出现非有限 UDM 反应项")
        if self.inventory:
            change[self.inventory] /= volume
        dc[self.row, self.cols] += change
        dc[self.row, self.fixed] = 0
