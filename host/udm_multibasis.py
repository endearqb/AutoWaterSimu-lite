"""Dimensional review for the public multi-basis UDM editor. Runtime expressions use NumPy's parser."""
import ast
import math
import re

import numpy as np
from numpy_core.udm import expression, FUNCTIONS


def combine(a, b, power=1):
    result = a.copy()
    for key, value in b.items():
        result[key] = result.get(key, 0) + power * value
    return {k: v for k, v in result.items() if v}


def dims(unit, hourly=False):
    if unit is None:
        raise ValueError("无法识别单位")
    result = unit["dims"].copy()
    if hourly and "d" in result:
        return combine(result, {"d": -1, "h": 1}, result["d"])
    return result


def concentration_dims(unit, label):
    if unit is None:
        raise ValueError("无法识别" + label)
    dim = dims(unit)
    native = any(k.startswith("custom:") and v == 1 for k, v in dim.items())
    if native and (len(dim) == 1 or (len(dim) == 2 and dim.get("volume") == -1)):
        return dim
    if (dim.get("volume") != -1 or len(dim) != 2 or
            not any(k.startswith(("mass:", "amount:")) and v == 1 for k, v in dim.items()) or
            not math.isclose(unit["scale"], 1)):
        raise ValueError(label + "须为与 g/m³ 或 mol/m³ 等值的浓度")
    return dim


def factors_of_24(node):
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
        return factors_of_24(node.left) + factors_of_24(node.right)
    return int(isinstance(node, ast.Constant) and node.value == 24)


def dimension(node, symbols, day_terms, in_day_product=False):
    def visit(n, shared_product=False):
        return dimension(n, symbols, day_terms, shared_product)
    if isinstance(node, ast.Constant):
        return {}
    if isinstance(node, ast.Name):
        return {} if node.id in ("pi", "e") else symbols[node.id]
    if isinstance(node, ast.UnaryOp):
        return visit(node.operand, in_day_product)
    if isinstance(node, (ast.BinOp, ast.Compare)):
        product = isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mult, ast.Div))
        shared = product and (in_day_product or any(isinstance(n, ast.Name) and n.id in day_terms for n in ast.walk(node)))
        left = visit(node.left, shared)
        right = visit(node.comparators[0] if isinstance(node, ast.Compare) else node.right, shared)
        if isinstance(node, ast.Compare) or isinstance(node.op, (ast.Add, ast.Sub)):
            if left != right:
                raise ValueError("相加减或比较的两项量纲不同")
            return {} if isinstance(node, ast.Compare) else left
        if isinstance(node.op, (ast.Mult, ast.Div)):
            # A literal 24 dividing a day-derived kinetic expression denotes h/d.
            # A second conversion leaves a day exponent and fails the declared unit.
            if shared and isinstance(node.op, ast.Div):
                right = combine(right, {"h": 1, "d": -1}, factors_of_24(node.right))
            return combine(left, right, -1 if isinstance(node.op, ast.Div) else 1)
        if isinstance(node.op, ast.Pow) and not right and isinstance(node.right, ast.Constant) and abs(node.right.value) <= 12:
            return {k: v*node.right.value for k, v in left.items() if v*node.right.value}
        if isinstance(node.op, ast.Pow):
            raise ValueError("幂指数需为绝对值不超过 12 的无量纲常数，例如用 0.6666667 表达 2/3")
    if isinstance(node, ast.Call):
        name, args = node.func.id, [visit(n) for n in node.args]
        if name == "pow":
            return visit(ast.BinOp(node.args[0], ast.Pow(), node.args[1]))
        if name in ("log", "exp") and args == [{}]:
            return {}
        if name == "sqrt":
            return {k: v/2 for k, v in args[0].items()}
        if name in ("min", "max", "clip") and args and any(d != args[0] for d in args):
            raise ValueError("上下限须与输入同量纲；浓度分数幂可用 C_ref*pow(max(C/C_ref,0),0.6666667)，C_ref 须为同单位正参数")
        if name == "abs" or (name in ("min", "max", "clip") and all(a == args[0] for a in args)):
            return args[0]
        if name == "where" and not args[0] and args[1] == args[2]:
            return args[1]
    raise ValueError("函数或运算的量纲无法验证")


def evaluate(source, symbols, states, daily=()):
    source = str(source).strip()
    tree = ast.parse(source, mode="eval")
    nodes = list(ast.walk(tree))
    if any(isinstance(n, ast.BitXor) for n in nodes):
        raise ValueError("^ 是异或；幂运算请用 pow(x, 0.6666667) 或 x ** 0.6666667")
    if len(nodes) > 128:
        raise ValueError("表达式超过 128 个语法节点")
    fn = expression(source, symbols)
    checks = []
    for node in nodes:
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            checks.append(("divide", expression(ast.unparse(node.right), symbols)))
        if isinstance(node, ast.Call) and node.func.id in ("log", "sqrt"):
            checks.append((node.func.id, expression(ast.unparse(node.args[0]), symbols)))
    values = []
    for state in states:
        with np.errstate(all="ignore"):
            for kind, get in checks:
                v = get(state)
                if kind == "divide" and (v == 0 or (isinstance(v, np.generic) and v < 1e-12)):
                    raise ValueError("初值或零浓度处分母为零或触发求解器截断")
                if (kind == "log" and v < 1e-12) or (kind == "sqrt" and v < 0):
                    raise ValueError("初值或零浓度处超出函数定义域")
            v = fn(state)
            if not math.isfinite(v):
                raise ValueError("初值或零浓度处结果非有限")
            values.append(v)
    uses_days = any(isinstance(n, ast.Name) and n.id in daily for n in nodes)
    return dimension(tree.body, symbols, daily), values, uses_days


def validate(data):
    c = data["candidate"]
    units = data["quantities"]
    project_units = dict(zip(data["keys"], data["units"]))
    explicit = c["time_conversion"] == "explicit_in_rate"
    problems, symbols, params, initial = [], {}, {}, {}
    def fail(field, message):
        problems.append({"field": field, "message": str(message)[:220]})
    def symbol(name):
        if (not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) or name.startswith("__") or
                name in symbols or name in FUNCTIONS or name in {"pi", "e", "constructor", "prototype"}):
            raise ValueError("符号无效、重复或保留：" + name)
    def require(actual, expected):
        if actual != expected:
            if any(v != int(v) for v in actual.values()):
                raise ValueError("分数幂产生非整数量纲；可用 C_ref*pow(max(C/C_ref,0),0.6666667)，C_ref 须为同单位正参数")
            raise ValueError("量纲不符，需要 " + str(expected) + "，得到 " + str(actual))
    if not c["name"].strip():
        fail("name", "填写模型名称")
    if not c["components"] or sorted(r["canonical"] for r in c["components"]) != sorted(data["keys"]):
        fail("components", "每个项目组分须恰好绑定一个局部变量")
    caught = (SyntaxError, ValueError, TypeError, KeyError, ArithmeticError, AttributeError, RecursionError)
    for i, row in enumerate(c["components"]):
        field, name = f"components.{i}", row["name"]
        part = ".name"
        try:
            symbol(name)
            key = row["canonical"]
            part = ".canonical"
            if key not in data["project_concentrations"]:
                raise ValueError("项目中没有此组分")
            part = ".project_unit"
            project_label = f"{key} 的项目单位「{project_units[key]}」"
            project = data["project_concentrations"][key]
            if "message" in project:
                raise ValueError(project["message"])
            kind = project["kind"]
            unit_basis = project["basis"] or kind
            expected = {"volume": -1, f"{kind}:{unit_basis}": 1}
            part = ".unit"
            local_label = f"局部单位「{row['unit']}」"
            dim = concentration_dims(units["components"][i], local_label)
            basis = units["bases"][i]
            part = ".basis"
            if not basis:
                raise ValueError("填写局部变量的计量基准")
            if basis != unit_basis:
                if not project["basis"]:
                    part = ".project_unit"
                    raise ValueError(project_label + "缺少与局部变量对应的计量基准")
                raise ValueError(f"局部计量基准须与项目组分 {key} 的「{unit_basis}」一致")
            part = ".unit"
            inventory = kind == "custom" and "volume" not in dim
            if inventory:
                expected.pop("volume")
            if dim != expected:
                raise ValueError(local_label + "与" + project_label + "量纲或计量基准不同")
            symbols[name] = dim
            part = ".canonical"
            v = data["initial"].get(key)
            if v is None or isinstance(v, bool) or not math.isfinite(float(v)) or float(v) < 0:
                raise ValueError("缺少有效的反应池初值")
            initial[name] = np.float64(v * data["volume"] if inventory else v)
        except caught as exc:
            fail(field + part, exc)
    for i, row in enumerate(c["parameters"]):
        field, name = f"parameters.{i}", row["name"]
        try:
            symbol(name)
            u = units["parameters"][i]
            symbols[name] = dims(u, not explicit)
            raw = row.get("override")
            raw = row["default_value"] if raw is None else raw
            if row["default_value"] is None or raw is None or row["source"].strip() in ("", "待定", "待补", "待标定"):
                raise ValueError("填写定义值和已确定的来源")
            params[name] = data["effective"][name]
            if not math.isfinite(params[name]):
                raise ValueError("换算后参数非有限")
        except caught as exc:
            fail(field + (".unit" if units["parameters"][i] is None else ".default_value"), exc)
    if not c["processes"]:
        fail("processes", "请添加反应过程")
    if problems:
        return problems
    parameter_dims = {k: symbols[k] for k in params}
    daily = {r["name"] for r, u in zip(c["parameters"], units["parameters"]) if u["dims"].get("d", 0) < 0}
    states = [{**params, **state} for state in (initial, dict.fromkeys(initial, np.float64(0)))]
    for i, row in enumerate(c["definitions"]):
        name = row["name"]
        try:
            symbol(name)
            got, values, uses_days = evaluate(row["expr"], symbols, states, daily)
            if uses_days:
                daily.add(name)
            u = units["definitions"][i]
            require(got, dims(u))
            if not math.isclose(u["scale"], 1) and not any(k.startswith("custom:") for k in got):
                raise ValueError("中间量须使用求解基准单位")
            symbols[name] = got
            for env, v in zip(states, values):
                env[name] = v
        except caught as exc:
            fail(f"definitions.{i}.expr", exc)
    names = set()
    for i, row in enumerate(c["processes"]):
        path = f"processes.{i}"
        if not row["name"].strip() or row["name"] in names:
            fail(path + ".name", "过程名为空或重复")
        names.add(row["name"])
        try:
            rate = dims(units["rates"][i])
            state = {k: v for k, v in rate.items() if k != "h"}
            if rate.get("h") != -1:
                raise ValueError("速率单位须为已标明基准的浓度/小时或项目总量/小时")
            concentration_dims({"dims": state, "scale": units["rates"][i]["scale"]}, "速率分子")
            got, _, _ = evaluate(row["rate_expr"], symbols, states, daily)
            require(got, rate)
        except caught as exc:
            fail(path + ".rate_expr", exc)
            continue
        nonzero = False
        for dest, coef in row["stoich_expr"].items():
            try:
                if dest not in initial:
                    raise ValueError("系数目标不属于本池局部组分")
                got, values, _ = evaluate(coef, parameter_dims, [params], daily)
                # A literal matrix zero, like a blank cell, contributes nothing on any basis.
                # A parameter currently set to zero still needs the declared target dimension.
                if not re.fullmatch(r"[+-]?(?:0+\.?0*|\.0+)(?:[eE][+-]?\d+)?", str(coef).strip()):
                    require(combine(got, rate), combine(symbols[dest], {"h": -1}))
                nonzero |= values[0] != 0
            except caught as exc:
                fail(path + ".stoich_expr." + dest, exc)
        if not nonzero:
            fail(path + ".stoich_expr", "至少一个有效系数须非零")
    return problems
