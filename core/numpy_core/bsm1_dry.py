"""BSM1 开环时变水力与十层二沉池；用调用方给出的完整父运行末点初始化。"""
import numpy as np
from scipy.integrate import solve_ivp
from scipy.sparse import csr_matrix

from .core import Result

NAMES = ("S_I", "S_S", "X_I", "X_S", "X_BH", "X_BA", "X_P", "S_O", "S_NO",
         "S_NH", "S_ND", "X_ND", "S_ALK")
P = [NAMES.index(k) for k in ("X_I", "X_S", "X_BH", "X_BA", "X_P", "X_ND")]
S = [i for i in range(13) if i not in P]
HOURS = np.arange(1345) / 4
TOL = 1e-9


def at_hour(series, h):
    # 官方采样时刻是 15 min 整点，文本中天数有十进制舍入。
    pos = min(max(h*4, 0.), len(series)-1)
    i = min(int(pos), len(series)-2)
    return series[i] + (pos-i)*(series[i+1]-series[i])


def tss(c):
    return 0.75 * c[..., P[:-1]].sum(axis=-1)


class WeatherPlant:
    def __init__(self, ratio, series, model, edges, seed):
        self.ratio = ratio
        self.series = np.asarray(series, dtype=np.float64)
        self.model = m = model
        self.seed = np.asarray(seed, dtype=np.float64)
        if self.series.shape != (len(HOURS), 14) or not np.isfinite(self.series).all() or (self.series < 0).any():
            raise ValueError("天气输入需要 1345 行非负有限的 13 组分与流量")
        if tuple(m.names) != NAMES or self.seed.shape != (18, 14) or not np.isfinite(self.seed).all():
            raise ValueError("BSM1 续算末点与模型的组分或节点不匹配")
        self.r = [m.node_ids.index(f"R{i}") for i in range(1, 6)]
        self.l = [m.node_ids.index(f"L{i}") for i in range(1, 11)]
        self.inlet = m.node_ids.index("feed")
        self.base = m.q.copy()
        variable = {"in","clarifier_feed","discharge",*(f"bio_{i}" for i in range(1,5)),
                    *(f"up_{i}" for i in range(2,6))}
        self.variable = np.array([e["edge_id"] in variable for e in edges])
        # 所有随进水变化的边增量相等，每个活动节点的净水量恒为零。
        if self.variable.sum() != len(variable):
            raise ValueError("BSM1 水力边不完整")
        for flows in (self.base, self.variable.astype(float)):
            net = np.bincount(m.dst, flows, minlength=len(m.node_ids))-np.bincount(m.src, flows, minlength=len(m.node_ids))
            if np.max(np.abs(net[~m.boundary])) > 1e-10:
                raise ValueError("BSM1 节点水量不平衡")
        if np.min(self.series[:, -1]) <= 385:
            raise ValueError("进水流量须大于排泥流量")

    def pack(self, reactors, layers):
        if self.ratio:
            layers = np.column_stack((tss(layers), layers[:, S]))
        return np.r_[reactors.ravel(), layers.ravel()]

    def unpack(self, state):
        reactors = state[:65].reshape(5, 13)
        if self.ratio:
            reduced = state[65:].reshape(10, 8)
            layers = np.empty((10, 13))
            layers[:, S] = reduced[:, 1:]
            layers[:, P] = reduced[:, :1] * (reactors[-1, P] / max(tss(reactors[-1]), 1e-30))
        else:
            layers = state[65:].reshape(10, 13)
        return reactors, layers

    def flows(self, feed):
        return self.base + self.variable*((feed[-1]-18446)/24)

    def rhs(self, h, state):
        feed = at_hour(self.series, h)
        # 更新本模拟独有的边流量；模型的 dq 对任意进水流量均为零。
        self.model.q = self.flows(feed)
        reactors, layers = self.unpack(state)
        y = self.seed.copy()
        y[self.inlet, :-1] = feed[:-1]
        y[self.r, :-1], y[self.l, :-1] = reactors, layers
        dy = self.model.rhs(h, y.ravel()).reshape(y.shape)
        # 对按比例模式，只积分层 TSS 与溶解组分，RAS 同时取重建的底流组分。
        return self.pack(dy[self.r, :-1], dy[self.l, :-1])

    def sparsity(self):
        # 给 BDF 数值雅可比保守的节点块结构；沉降的不可沉降组分依赖 R5。
        widths = [13]*5 + [8 if self.ratio else 13]*10
        edges = np.cumsum([0, *widths])
        mask = np.zeros((edges[-1], edges[-1]), dtype=bool)
        for row in range(15):
            neighbors = {row}
            if row == 0:
                neighbors.update((4, 14))
            elif row < 5:
                neighbors.add(row-1)
            else:
                neighbors.update((4, max(5,row-1), min(14,row+1)))
            for j in neighbors:
                mask[edges[row]:edges[row+1], edges[j]:edges[j+1]] = True
        return csr_matrix(mask)

    def integrate_state(self, initial, hours, tolerance, max_step_h):
        sol = solve_ivp(self.rhs, (hours[0], hours[-1]), initial, t_eval=hours, method="BDF",
                        max_step=max_step_h, rtol=tolerance, atol=tolerance, jac_sparsity=self.sparsity())
        if not sol.success or not np.array_equal(sol.t, hours):
            raise RuntimeError(sol.message)
        if not np.isfinite(sol.y).all() or sol.y.min() < -tolerance:
            raise RuntimeError("动态输出含非有限或负浓度")
        return sol

    def run(self, tolerance, max_step_h):
        init = self.pack(self.seed[self.r, :-1], self.seed[self.l, :-1])
        sol = self.integrate_state(init, HOURS, tolerance, max_step_h)
        layers = np.stack([self.unpack(x)[1] for x in sol.y.T])
        if not np.isfinite(sol.y).all() or np.min(layers) < -tolerance or np.min(sol.y) < -tolerance:
            raise RuntimeError("动态输出含非有限或负浓度")
        return layers, sol.nfev, sol.njev

    def trajectory(self, tolerance=TOL, max_step_h=.05):
        initial = self.pack(self.seed[self.r, :-1], self.seed[self.l, :-1])
        sol = self.integrate_state(initial, HOURS, tolerance, max_step_h)
        states = np.repeat(self.seed[None, :, :], len(HOURS), axis=0)
        effluent, waste = (self.model.node_ids.index(n) for n in ("effluent", "waste"))
        for i, state in enumerate(sol.y.T):
            reactors, layers = self.unpack(state)
            states[i, self.r, :-1], states[i, self.l, :-1] = reactors, layers
            states[i, self.inlet, :-1] = self.series[i, :-1]
            states[i, effluent, :-1], states[i, waste, :-1] = layers[0], layers[-1]
        if not np.isfinite(states).all() or states[:, :, :-1].min() < -tolerance:
            raise ValueError("完整天气轨迹含无效浓度")
        return Result(HOURS, states, sol.nfev), np.stack([self.flows(row) for row in self.series])


# Public name used by the original dry-weather benchmark.
DryPlant = WeatherPlant
