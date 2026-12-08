"""单座分层二沉池。静态拓扑只编译一次，各层污泥和进水浓度逐次求导重算。"""
import numpy as np


class Settler:
    def __init__(self, spec, edges, model):
        self.s = spec
        layers = spec["layer_node_ids"]
        feed = spec["feed_layer"]
        if (len(set(layers)) != len(layers) or type(feed) is not int or not 1 < feed < len(layers)
                or not all(name in model.node_ids for name in layers)):
            raise ValueError("无效的层节点或进水层号")
        self.rows = np.array([model.node_ids.index(k) for k in layers])
        if any(model.node_types[i] not in {"tank", "settler_layer"} for i in self.rows):
            raise ValueError("二沉池层必须是内部非反应节点")
        pairs = [(e["source_node_id"], e["target_node_id"]) for e in edges]
        if (any(e["law"] != "takacs" or e["settler_id"] != spec["settler_id"] for e in edges)
                or sorted(pairs) != sorted(zip(layers[:-1], layers[1:]))):
            raise ValueError("每对相邻层必须恰好有一条向下的 Takács 传质边")
        particles, factors = spec["particulate_components"], spec["tss_factors"]
        if (len(set(particles)) != len(particles) or not set(particles) <= set(model.names)
                or not factors or not set(factors) <= set(particles)
                or not all(np.isfinite(v) and v > 0 for v in factors.values())):
            raise ValueError("无效的颗粒组分或 TSS 折算系数")
        self.weights = np.array([factors.get(k, 0.) for k in model.names])
        self.mask = np.array([k in particles for k in model.names])
        self.clear = np.arange(1, len(layers)) < feed
        self.area, self.v0, self.vmax, self.rh, self.rp, self.xt = (
            float(spec[k]) for k in ("area_m2", "v0_m_h", "v_max_m_h", "r_h_L_mg", "r_p_L_mg", "x_threshold_mg_L"))
        self.fns = float(spec.get("f_ns", 0))
        if (not np.isfinite([self.area, self.v0, self.vmax, self.rh, self.rp, self.xt, self.fns]).all()
                or min(self.area, self.v0, self.vmax, self.rh) <= 0 or self.rp <= self.rh
                or self.xt < 0 or not 0 <= self.fns <= 1):
            raise ValueError("无效的沉降参数")
        index = {row: i for i, row in enumerate(self.rows)}
        feed_edges = []
        for e, (s, t) in enumerate(zip(model.src, model.dst)):
            u, d = index.get(s), index.get(t)
            if u is None and d is None:
                continue
            if not ((model.a[e] == 1).all() and (model.b[e] == 0).all()):
                raise ValueError("池内及进出池水力边必须使用恒等浓度变换")
            if u is None and d == feed - 1:
                feed_edges.append(e)
            elif u is not None and d is None and u in (0, len(layers)-1):
                continue
            elif u is not None and d is not None and ((u < feed and d == u-1) or (u >= feed-1 and d == u+1)):
                continue
            else:
                raise ValueError("水力边与进水层、出水层或流向不符")
        self.feed_src = model.src[feed_edges]
        self.feed_edges = feed_edges
        self.feed_q = model.q[feed_edges]
        self.total_feed = self.feed_q.sum()
        if (model.delay.variable_volume[self.rows].any() or not np.allclose(model.dq[self.rows], 0, rtol=0, atol=1e-10)
                or (self.fns and not self.total_feed)):
            raise ValueError("各层须恒容；非零 f_ns 需要正进水量")

    def flux(self, c, flows=None):
        """输入非负节点浓度；返回从顶向底各界面的逐组分通量 g/h。"""
        local = c[self.rows]
        x = local @ self.weights                                     # TSS，mg/L
        feed_q, total_feed = self.feed_q, self.total_feed
        if flows is not None:
            feed_q = flows[self.feed_edges]
            total_feed = feed_q.sum()
        x_feed = (c[self.feed_src] @ self.weights) @ feed_q / max(total_feed, 1e-30)
        star = np.maximum(x - self.fns * x_feed, 0)
        velocity = np.clip(self.v0 * (np.exp(-self.rh*star) - np.exp(-self.rp*star)), 0, self.vmax)
        potential = velocity * x                                     # g/(m²·h)
        j = np.where(self.clear & (x[1:] <= self.xt), potential[:-1],
                     np.minimum(potential[:-1], potential[1:]))
        # 权重用于定义 TSS；回分用源层各颗粒自身浓度，不能再乘一次权重。
        composition = local[:-1] * self.mask / np.maximum(x[:-1, None], 1e-30)
        return self.area * j[:, None] * composition

    def apply(self, c, dm, flows=None):
        flux = self.flux(c, flows)
        dm[self.rows[:-1]] -= flux
        dm[self.rows[1:]] += flux
