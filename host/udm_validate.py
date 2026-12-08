"""Validate the bounded UDM v1 editor subset with the same core used for compute."""
import ast
import json
import math
import re
import sys

import numpy as np
from numpy_core.udm import FUNCTIONS, expression

ALLOWED_FUNCTIONS = set(FUNCTIONS)
RESERVED_CONSTANTS = {"pi", "e"}

# Exponents of concentration and time in mg/L and hours.
UNITS = {"1": (0, 0), "mg/L": (1, 0), "1/h": (0, -1), "1/d": (0, -1),
         "mg/L/h": (1, -1), "mg/L/d": (1, -1), "h": (0, 1)}
SCALAR = (0, 0)
RATE = (1, -1)


def dimension(node, symbols):
    if isinstance(node, ast.Constant):
        return SCALAR
    if isinstance(node, ast.Name):
        return SCALAR if node.id in RESERVED_CONSTANTS else symbols[node.id]
    if isinstance(node, ast.UnaryOp):
        return dimension(node.operand, symbols)
    if isinstance(node, ast.BinOp):
        left, right = dimension(node.left, symbols), dimension(node.right, symbols)
        if isinstance(node.op, (ast.Add, ast.Sub)):
            if left != right:
                raise ValueError("相加减的两项量纲不同")
            return left
        if isinstance(node.op, (ast.Mult, ast.Div)):
            sign = 1 if isinstance(node.op, ast.Mult) else -1
            return tuple(a + sign*b for a, b in zip(left, right))
        if isinstance(node.op, ast.Pow):
            if right != SCALAR or not isinstance(node.right, ast.Constant) or abs(node.right.value) > 12:
                raise ValueError("幂指数需为绝对值不超过 12 的无量纲常数，例如用 0.6666667 表达 2/3")
            return tuple(a*node.right.value for a in left)
    if isinstance(node, ast.Call):
        name = node.func.id
        args = [dimension(n, symbols) for n in node.args]
        if name == "pow" and len(args) == 2:
            return dimension(ast.BinOp(node.args[0], ast.Pow(), node.args[1]), symbols)
        if name in ("exp", "log") and args == [SCALAR]:
            return SCALAR
        if name == "sqrt" and len(args) == 1:
            return tuple(a/2 for a in args[0])
        if name == "abs" and len(args) == 1:
            return args[0]
        if name in ("min", "max", "clip") and args and any(d != args[0] for d in args):
            raise ValueError("上下限须与输入同量纲；浓度分数幂可用 C_ref*pow(max(C/C_ref,0),0.6666667)，C_ref 须为同单位正参数")
        if name in ("min", "max", "clip") and args and all(d == args[0] for d in args):
            if (name == "clip" and len(args) == 3) or (name != "clip" and len(args) >= 2):
                return args[0]
    raise ValueError("函数参数或运算的量纲无法验证")


def validate(data):
    c, issues = data["candidate"], []
    def issue(field, message):
        issues.append({"field":field,"message":message})
    if not c["name"].strip():
        issue("name", "填写模型名称")
    rows, params = c["components"], c["parameters"]
    global_names = [r["canonical"] for r in rows]
    project_units = dict(zip(data["keys"], data["units"]))
    if sorted(global_names) != sorted(data["keys"]):
        issue("components", "请将每个项目组分恰好绑定一次")
    dims, values, initial = {}, {}, {}
    for group, records in (("components", rows), ("parameters", params)):
        for i, row in enumerate(records):
            name, unit = row["name"], row["unit"]
            field = f"{group}.{i}"
            if (not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name) or name.startswith("__") or
                name in dims or name in ALLOWED_FUNCTIONS | RESERVED_CONSTANTS or name in ("constructor","prototype")):
                issue(field+".name", "符号无效、重名或为保留名称")
            if group == "components":
                key = row["canonical"]
                u = data["single_basis_units"][i]
                mass = "mass:" + u["basis"]
                if key in project_units:
                    project = data["project_concentrations"][key]
                    if "message" in project:
                        issue(field+".project_unit", project["message"])
                    elif project["kind"] != "mass":
                        issue(field+".project_unit", f"请核对 {key} 的项目单位「{project_units[key]}」及计量基准，单基准模型需要与 mg/L 等值的质量浓度")
                    elif project["basis"] and u["basis"] and project["basis"] != u["basis"]:
                        issue(field+".basis", f"局部计量基准与项目组分 {key} 的计量基准不同")
                if not u["basis"]:
                    issue(field+".basis", "填写 mg/L 的计量基准")
                elif u["local"] != mass:
                    issue(field+".unit", f"局部单位「{unit}」须为同基准、与 mg/L 等值的质量浓度")
                dims[name] = UNITS["mg/L"]
                concentration = data["initial"].get(key)
                try:
                    initial[name] = float(concentration)
                    if not math.isfinite(initial[name]) or initial[name] < 0: raise ValueError()
                except (TypeError, ValueError):
                    issue(field+".canonical","该组分缺少有效反应池初值")
            else:
                if unit not in UNITS:
                    issue(field+".unit", "单位不在当前可核验范围")
                dims[name] = UNITS.get(unit)
                value = row.get("override")
                if value is None: value = row["default_value"]
                if row["default_value"] is None or value is None or not row["source"].strip() or row["source"].strip() in ("待定","待补","待标定"):
                    issue(field+".default_value","填写已确定的参数值及来源")
                else:
                    values[name] = value / 24 if unit in ("1/d","mg/L/d") else value
    if len({u["basis"] for u in data["single_basis_units"]}) > 1:
        issue("components","首版只支持同一计量基准；不同基准需显式换算")
    if not c["processes"]:
        issue("processes","请添加反应过程")
    if issues: return issues
    process_names = set()
    for i, row in enumerate(c["processes"]):
        field = f"processes.{i}"
        if not row["name"].strip() or row["name"] in process_names:
            issue(field+".name","过程名为空或重复")
        process_names.add(row["name"])
        if not any(row["stoich"].values()) or set(row["stoich"])-set(initial):
            issue(field+".stoich","矩阵须引用已声明组分，且至少一个系数非零")
        if c.get("conserve_mass"):
            coeffs = list(row["stoich"].values())
            if abs(sum(coeffs)) > 1e-10 * max(1.0, sum(map(abs, coeffs))):
                issue(field+".stoich", "已声明等质量守恒，该过程计量系数之和应为零")
        expr = row["rate_expr"]
        symbols = set(dims)
        try:
            tree = ast.parse(expr, mode="eval")
            if any(isinstance(n, ast.BitXor) for n in ast.walk(tree)):
                raise ValueError("^ 是异或；幂运算请用 pow(x, 0.6666667) 或 x ** 0.6666667")
            if sum(1 for _ in ast.walk(tree)) > 128:
                raise ValueError("表达式超过 128 个语法节点")
            unknown = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)} - symbols - ALLOWED_FUNCTIONS - RESERVED_CONSTANTS
            if unknown: raise ValueError("未知符号 " + ", ".join(sorted(unknown)))
            actual = dimension(tree.body, dims)
            if actual != RATE:
                if any(v != int(v) for v in actual):
                    raise ValueError("分数幂产生非整数量纲；可用 C_ref*pow(max(C/C_ref,0),0.6666667)，C_ref 须为同单位正参数")
                raise ValueError("速率的量纲应为 mg/L/h")
            def compile_rate(source):
                return expression(source, symbols)
            evaluate = compile_rate(expr)
            for concentrations in (initial, dict.fromkeys(initial,0.0)):
                env = {**values, **{name: np.float64(v) for name, v in concentrations.items()}}
                # The solver clamps divisors and log/sqrt inputs. Expose those cases at review.
                for node in ast.walk(tree):
                    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
                        divisor = compile_rate(ast.unparse(node.right))(env)
                        if (isinstance(divisor, np.generic) and float(divisor) < 1e-12) or float(divisor) == 0:
                            raise ValueError("初值或零浓度处的分母为零或触发求解器截断")
                    if isinstance(node, ast.Call) and node.func.id in ("log", "sqrt"):
                        argument = float(compile_rate(ast.unparse(node.args[0]))(env))
                        if argument < 0 or (node.func.id == "log" and argument < 1e-12):
                            raise ValueError("初值或零浓度处的函数自变量超出定义域")
                if not math.isfinite(float(evaluate(env))):
                    raise ValueError("初值或零浓度处速率非有限")
        except (SyntaxError, ValueError, TypeError, KeyError, RuntimeError, ArithmeticError, AttributeError) as e:
            issue(field+".rate_expr",str(e)[:220])
    return issues


def main():
    data = json.load(sys.stdin.buffer) if sys.argv[1] == "--stdin" else json.loads(sys.argv[1])
    validator = validate
    if data["candidate"].get("schema_version") == "udm_draft.v2":
        from udm_multibasis import validate as validator
    print(json.dumps(validator(data), ensure_ascii=False))


if __name__ == "__main__":
    main()
