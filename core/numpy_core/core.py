"""独立 CPU float64 前向模拟；安装此模块无需 Torch 或原 worker。"""
from dataclasses import dataclass
import math
from time import perf_counter

import numpy as np
from scipy.integrate import solve_ivp
from scipy.sparse import csc_matrix

from .formula_transfer import FormulaTransfer
from .intensive import declarations, mix_outlets
from .flow_program import FlowProgram
from .hydraulic_delay import DelayFlows
from .udm import NODE_FIELDS
from .reaction_backend import build_reactions


@dataclass
class Result:
    times: np.ndarray
    state: np.ndarray  # [保存时刻, 节点, 组分与最后一列体积]
    nfev: int
    accuracy: dict | None = None


class NumericalStateError(RuntimeError):
    def __init__(self, issue):
        self.issue = issue
        if issue["kind"] == "above_range":
            rule = f"高于上限 {issue['threshold']:.8g}"
        elif issue["kind"] in ("negative_concentration", "below_range"):
            rule = f"低于下限 {issue['threshold']:.8g}"
        else:
            rule = "容积必须大于 0" if issue["kind"] == "nonpositive_volume" else "要求有限值"
        value = issue["value"]
        shown = format(value, ".9g") if isinstance(value, float) else value
        super().__init__(f"保存点 {issue['index']}（{issue['time_h']:g} h），{issue['node_id']} / "
                         f"{issue['component'] or '容积'} = {shown} {issue['unit']}，{rule}")


def check_saved_state(state, times, tol, axes):
    floor = -max(10*tol, 1e-9)
    invalid = ~np.isfinite(state)
    invalid[:, :, -1] |= state[:, :, -1] <= 0
    invalid[:, :, :-1] |= state[:, :, :-1] < floor
    intensive = axes[3] if len(axes) > 3 else {}
    for col, field in intensive.items():
        invalid[:, :, col] = field.outside(state[:, :, col])
    if invalid.any():
        i, n, k = map(int, np.unravel_index(invalid.argmax(), state.shape))
        nodes, components, units = axes[:3]
        volume = k == state.shape[-1] - 1
        value = float(state[i, n, k])
        kind = "nonfinite" if not math.isfinite(value) else "nonpositive_volume" if volume else "negative_concentration"
        threshold = None if kind == "nonfinite" else 0 if volume else floor
        unit = "m³" if volume else units[k]
        if k in intensive:
            field = intensive[k]
            unit = field.unit
            if math.isfinite(value):
                below = value < field.minimum + field.offset
                kind = "below_range" if below else "above_range"
                threshold = field.minimum if below else field.maximum
                value -= field.offset
        raise NumericalStateError(dict(kind=kind, index=i, time_h=float(times[i]), node_id=nodes[n],
                                       component=None if volume else components[k], unit=unit,
                                       value=value if math.isfinite(value) else str(value), threshold=threshold))


def integrate(rhs, initial, times, tol, *, method="LSODA", axes=None, refine=False, **solver_options):
    """每次从冻结初值积分。只有相邻两次完整、有效的解可以比较。"""
    if axes is None:
        axes = (tuple(map(str, range(initial.shape[0]))), tuple(map(str, range(initial.shape[1]-1))),
                ("",)*(initial.shape[1]-1))
    attempts = []
    accuracy = dict(requested_atol=tol, requested_rtol=tol, attempts=attempts)
    minimum = float(100*np.finfo(float).eps)
    local = max(tol, minimum) if refine else tol
    previous = None
    total = 0

    def fail(error, reason):
        if refine:
            accuracy.update(reason=reason, nfev=total)
            error.accuracy = accuracy
        raise error

    for step in range(7 if refine else 1):
        finer = max(local/10, minimum)
        can_compare = step < 6 and finer < local
        attempt = dict(tolerance=local, nfev=0, status="failed")
        attempts.append(attempt)
        accuracy.update(local_tolerance=local, refinements=step)
        start = perf_counter()
        try:
            sol = solve_ivp(rhs, (times[0], times[-1]), initial.flatten(), method=method,
                            t_eval=times, rtol=local, atol=local, **solver_options)
            attempt["nfev"] = int(sol.nfev)
            total += attempt["nfev"]
            if not sol.success or not np.array_equal(sol.t, times):
                raise RuntimeError(f"积分未完成: {sol.message}")
            state = sol.y.T.reshape(len(times), *initial.shape)
            check_saved_state(state, sol.t, local, axes)
        except NumericalStateError as error:
            issue = error.issue
            attempt["issue"] = issue
            # A later empty tank or non-finite value makes the entire trajectory unsafe to retry.
            retry = (refine and issue["kind"] == "negative_concentration" and issue["index"] > 0
                     and step <= 4 and finer > minimum and np.isfinite(state).all()
                     and (state[:, :, -1] > 0).all())
            if not retry:
                fail(error, "invalid_state")
            attempt["status"] = "discarded"
            accuracy.setdefault("first_discarded", issue)
            previous, local = None, finer
            continue
        except (ValueError, TypeError, KeyError, ArithmeticError, RuntimeError) as error:
            fail(error, "integration_failed")
        finally:
            attempt["elapsed_ms"] = round(1000*(perf_counter()-start), 3)
        if not refine:
            return Result(sol.t, state, total)
        attempt["status"] = "valid"
        if previous is not None:
            fraction = float(np.max(abs(state-previous)/(tol*(1+abs(state)))))
            if not math.isfinite(fraction):
                fail(RuntimeError("保存点误差非有限"), "invalid_error")
            attempt["max_grid_fraction"] = fraction
            if fraction <= 1:
                accuracy.update(nfev=total, reason="converged", max_grid_fraction=fraction)
                return Result(sol.t, state, total, accuracy)
        if not can_compare:
            if finer >= local:
                fail(RuntimeError("已达到双精度下限，保存点仍未满足请求容差"), "precision_limit")
            fail(RuntimeError("稀疏 BDF 加密后保存点仍未收敛到请求容差"), "refinement_limit")
        previous, local = state, finer


def _names(items, what):
    if not items or not all(isinstance(i, str) and i for i in items) or len(set(items)) != len(items):
        raise ValueError(f"{what} 不能为空或重复")
    return tuple(items)


class Model:
    """通用水力与 UDM 内核。专用模型可在外层适配器中装配。"""
    job_types = {"simulation.udm.v1", "simulation.material_balance.v1"}
    families = {None, "udm", "material_balance"}
    node_fields = {"input": set(), "output": set(), "tank": set(), "hydraulic_delay": {"delay_seconds"}, "udm": NODE_FIELDS}
    extra_fields = set()

    def __init__(self, payload, *, initial_roundoff=0., reaction_backend=None):
        p = payload
        fields = {"schema_version", "simulation_input_id", "process_graph_id", "process_graph_version",
                  "job_type", "component_schema", "nodes", "edges", "parameters", "runtime_options",
                  "time_segments", "metadata", "formula_transfers", "hydraulics"} | self.extra_fields
        if set(p) - fields:
            raise ValueError(f"不支持的输入字段: {sorted(set(p)-fields)}")
        if (p.get("schema_version") not in ("simulation_input.v1", "simulation_input.v2") or
                p.get("job_type") not in self.job_types):
            raise ValueError("不支持该输入版本或任务类型")
        if p.get("time_segments") or set(p.get("runtime_options", {})) - {"model_family"}:
            raise ValueError("仅支持单时段和默认运行选项")
        if p.get("runtime_options", {}).get("model_family") not in self.families:
            raise ValueError("不支持指定的反应模型")
        params = p["parameters"]
        if set(params) - {"hours", "steps_per_hour", "solver_method", "tolerance", "max_step_h"} or params["solver_method"] not in {"scipy_solver", "lsoda", "bdf_sparse"}:
            raise ValueError("积分设置需要支持的方法和等间隔输出")
        self.hours, self.tol = float(params["hours"]), float(params["tolerance"])
        self.method = params["solver_method"]
        self.max_step = float(params.get("max_step_h", np.inf))
        if "max_step_h" in params and (not np.isfinite(self.max_step) or self.max_step <= 0):
            raise ValueError("内部最大步长必须为有限正数")
        steps = params["steps_per_hour"]
        n = self.hours * steps
        if (not np.isfinite([self.hours, self.tol, n]).all() or self.hours <= 0 or self.tol <= 0
                or type(steps) is not int or n < 1 or not math.isclose(n, round(n), rel_tol=0, abs_tol=1e-10)):
            raise ValueError("无效的时长、容差或保存步数")
        self.times = np.linspace(0, self.hours, round(n) + 1)
        schema = p["component_schema"]
        if not isinstance(schema["unit"], str) or not schema["unit"].strip():
            raise ValueError("须指定组分浓度的统一单位")
        self.names = _names(schema["components"], "组分名")
        nodes, edges = p["nodes"], p["edges"]
        self.node_ids = _names([x["node_id"] for x in nodes], "节点 ID")
        self.axes = (self.node_ids, self.names, tuple(schema.get("units", {}).get(k, schema["unit"]) for k in self.names))
        self.intensive = declarations(p, self.names)
        if self.intensive:
            self.axes += (self.intensive,)
        self.node_types = tuple(x["node_type"] for x in nodes)
        for node in nodes:
            t = node["node_type"]
            supported = {"node_id", "node_type", "is_inlet", "is_outlet", "initial_concentrations", "initial_volume"}
            if t in ("tank", "udm"):
                supported.add("volume_mode")
                if node.get("volume_mode", "fixed") not in ("fixed", "variable"):
                    raise ValueError(f"{node['node_id']} 的容积模式无效")
            if set(node) - (supported | self.node_fields.get(t, set())):
                raise ValueError(f"节点 {node['node_id']} 含不支持的配置")
            if (t not in self.node_fields
                    or node["is_inlet"] is not (t == "input") or node["is_outlet"] is not (t == "output")):
                raise ValueError("无效的节点类型或边界标记")
            if set(node["initial_concentrations"]) != set(self.names):
                raise ValueError("节点浓度列不匹配")
        self.initial = np.array([[node["initial_concentrations"][k] for k in self.names]
                                 + [node["initial_volume"]] for node in nodes], dtype=np.float64)
        if not np.isfinite(self.initial).all() or (self.initial[:, -1] <= 0).any() or (self.initial[:, :-1] < -initial_roundoff).any():
            raise ValueError("无效的初始浓度或池容")
        for col, field in self.intensive.items():
            wrong = np.flatnonzero(field.outside(self.initial[:, col]))
            if wrong.size:
                raise ValueError(f"{self.node_ids[wrong[0]]}.{self.names[col]} 初值超出声明范围（{field.unit}）")
        self.boundary = np.array([t in {"input", "output"} for t in self.node_types])
        self.storage_rows = np.flatnonzero([n.get("volume_mode") == "variable" for n in nodes])
        self.constant_volume = ~self.boundary
        self.constant_volume[self.storage_rows] = False
        self.src = np.array([self.node_ids.index(e["source_node_id"]) for e in edges], dtype=np.intp)
        self.dst = np.array([self.node_ids.index(e["target_node_id"]) for e in edges], dtype=np.intp)
        self.q = np.array([e["flow_rate"] for e in edges], dtype=np.float64)
        self.edge_ids = tuple(e["edge_id"] for e in edges)
        if edges:
            _names(list(self.edge_ids), "边 ID")
        self.a = np.ones((len(edges), len(self.names)))
        self.b = np.zeros_like(self.a)
        for i, e in enumerate(edges):
            if set(e) - {"edge_id", "source_node_id", "target_node_id", "flow_rate", "concentration_transform", "flow_from_delay"}:
                raise ValueError(f"水力边 {e['edge_id']} 含不支持的配置")
            for k, coeff in e.get("concentration_transform", {}).items():
                if set(coeff) != {"a", "b"}:
                    raise ValueError("浓度变换必须指定 a、b")
                j = self.names.index(k)
                self.a[i, j], self.b[i, j] = coeff["a"], coeff["b"]
        if not all(np.isfinite(v).all() for v in (self.q, self.a, self.b)) or (self.q < 0).any():
            raise ValueError("无效的流量或浓度变换")
        for col in self.intensive:
            if np.any(self.a[:, col] != 1) or np.any(self.b[:, col] != 0):
                raise ValueError(f"{self.names[col]} 是强度量，水力边只能原值输运")
        self.delay = DelayFlows(self, nodes, edges)
        if "hydraulics" in p and self.delay.rows.size:
            raise ValueError("时变水力不能同时使用延迟出流")
        self.flow_program = FlowProgram(p["hydraulics"], self, edges, schema) if "hydraulics" in p else None
        initial_flows = self.hydraulic_flows(self.initial)
        self.dq = self.net_flow(initial_flows)
        if self.flow_program is not None:
            self.dq[~self.boundary] = 0.
            if self.storage_rows.size:
                self.storage_volumes([self.hours])  # Includes minima between forcing samples.
        # 仅对不受延迟流量影响的节点使用固定净流量的排空预测。
        fixed_flow = ~(self.boundary | self.delay.variable_volume)
        empty = fixed_flow & (self.initial[:, -1] + self.hours*self.dq <= 0)
        if empty.any():
            raise ValueError(f"{self.node_ids[np.flatnonzero(empty)[0]]} 将于模拟时段内排空，请调整时段或流量")
        reactive = [(i, node) for i, node in enumerate(nodes) if node["node_type"] == "udm"
                    and (node.get("udm_processes") or node.get("udmProcesses"))]
        self.udm_rows, self.reactions = build_reactions(reactive, self.names, reaction_backend)
        if self.intensive and any(set(self.intensive).intersection(r.cols) for r in self.udm_rows):
            raise ValueError("强度量不能绑定物料反应")
        groups = p.get("formula_transfers", [])
        if groups:
            ids = [e["edge_id"] for e in edges + p.get("transfer_edges", [])]
            ids.extend(e["edge_id"] for group in groups for e in group["edges"])
            _names(ids, "边 ID")
        self.formula_groups = []
        for group in groups:
            try:
                self.formula_groups.append(FormulaTransfer(group, self))
            except (TypeError, KeyError, ValueError) as exc:
                raise ValueError(f"{group.get('group_id', '传质组')}: {exc}") from exc
        self.transfers = [group.apply for group in self.formula_groups]
        self.flow_transfers = []
        self.configure_extensions(p)

    def configure_extensions(self, payload):
        """可选扩展可向 reactions、transfers 注册求导函数。"""

    def hydraulic_flows(self, state, time=0.):
        """给定节点浓度和体积，返回按 JSON 边顺序排列的瞬时水量 (m³/h)。"""
        if self.flow_program is not None:
            return self.flow_program.at(time)
        if self.delay.rows.size:
            return self.delay.resolve(self.q, state[:, -1])
        return self.q

    def net_flow(self, q):
        count = len(self.node_ids)
        return np.bincount(self.dst, q, minlength=count) - np.bincount(self.src, q, minlength=count)

    def storage_volumes(self, times):
        """Exact integral of the prescribed net flows, for preflight and saved-volume replay."""
        times = np.asarray(times)
        initial = self.initial[self.storage_rows, -1]
        if self.flow_program is None:
            return initial + np.outer(times, self.dq[self.storage_rows])
        knots = self.flow_program.knots
        net = np.array([self.net_flow(self.flow_program.at(t))[self.storage_rows] for t in knots])
        dt = np.diff(knots)[:, None]
        slopes = np.diff(net, axis=0) / dt
        gains = dt * (net[:-1] + net[1:]) / 2
        volumes = np.vstack([initial, initial + np.cumsum(gains, axis=0)])
        # A tank draining then filling can empty strictly between two positive endpoint volumes.
        turning = np.divide(-net[:-1], slopes, out=np.zeros_like(slopes), where=(net[:-1] < 0) & (net[1:] > 0))
        minimum = np.minimum(volumes[1:], volumes[:-1] + net[:-1] * turning / 2)
        empty = np.argwhere(minimum <= 0)
        if empty.size:
            interval, col = empty[0]
            name = self.node_ids[self.storage_rows[col]]
            raise ValueError(f"{name} 将在 {knots[interval]:g}–{knots[interval+1]:g} h 内排空，请调整时段或流量")
        k = np.clip(np.searchsorted(knots, times, side="right") - 1, 0, len(knots) - 2)
        elapsed = (times - knots[k])[:, None]
        return volumes[k] + elapsed * (net[k] + slopes[k] * elapsed / 2)

    def rhs(self, t, flat):
        """图上各边先守恒结算质量，再将质量与体积变化转成节点浓度导数。"""
        y = flat.reshape(self.initial.shape)
        c, volume = y[:, :-1].copy(), np.maximum(y[:, -1:], 1e-6)
        if self.storage_rows.size:
            # Preflight requires positive storage, including during drawdown.
            volume[self.storage_rows] = y[self.storage_rows, -1:]
        q = self.flow_program.at(t, c) if self.flow_program is not None else self.hydraulic_flows(y)
        dq = self.dq
        if self.flow_program is not None and self.storage_rows.size:
            dq = np.where(self.constant_volume, 0., self.net_flow(q))
        if self.delay.rows.size:
            dq = self.net_flow(q)
            volume[self.delay.rows] = y[self.delay.rows, -1:]
        water = q[:, None] * (self.a * c[self.src] + self.b)
        incoming, outgoing = np.zeros_like(c), np.zeros_like(c)
        np.add.at(incoming, self.dst, water)
        np.add.at(outgoing, self.src, water)
        dm = incoming - outgoing
        rate_inputs = np.maximum(c, 0)
        for transfer in self.transfers:
            transfer(rate_inputs, dm)
        for transfer in self.flow_transfers:
            transfer(rate_inputs, dm, q)
        dc = (dm - c * dq[:, None]) / volume
        for reaction in self.reactions:
            reaction(rate_inputs, dc, volume)
        # Identity transport, same fluid and one constant heat capacity:
        # dx/dt = sum(Q_in * (x_in - x)) / V + source, including variable V.
        for col, field in self.intensive.items():
            net = np.bincount(self.dst, q * (c[self.src, col] - c[self.dst, col]), minlength=len(c))
            dc[:, col] = net / volume[:, 0] + field.source
        dy = np.column_stack((dc, dq))
        dy[self.boundary] = 0
        return dy.ravel()

    def solve(self, *, sparse_bdf=None):
        if sparse_bdf is None:
            sparse_bdf = self.method == "bdf_sparse"
        maximum = min(self.max_step, self.flow_program.max_step if self.flow_program else np.inf)
        options = {"max_step": maximum}
        if sparse_bdf:
            # Include every remote concentration read by a transfer formula in the Jacobian.
            if self.delay.rows.size or self.flow_transfers or len(self.transfers) != len(self.formula_groups):
                raise ValueError("稀疏积分需要固定水力和显式公式传质组")
            blocks = np.eye(len(self.node_ids), dtype=bool)
            blocks[self.dst, self.src] = True
            for group in self.formula_groups:
                for _, rows, _ in group.inputs:
                    blocks[group.src, rows] = True
                    blocks[group.dst, rows] = True
            blocks[self.boundary] = False
            width = self.initial.shape[1]
            pattern = csc_matrix(np.kron(blocks, np.ones((width, width), dtype=bool)))
            options["jac_sparsity"] = pattern
        method = "BDF" if sparse_bdf or (self.method == "scipy_solver" and self.delay.rows.size) else "LSODA"
        result = integrate(self.rhs, self.initial, self.times, self.tol, method=method, axes=self.axes,
                           refine=sparse_bdf and self.method == "bdf_sparse", **options)
        if self.flow_program is not None:
            for t, state in zip(result.times, result.state):
                self.flow_program.at(t, state[:, :-1])
        if self.intensive:
            mix_outlets(self, result)
            check_saved_state(result.state, result.times, self.tol, self.axes)
        return result
