"""由延迟节点的有效水量 V 推导出口流量 Q = V / τ。"""
import numpy as np


class DelayFlows:
    def __init__(self, model, nodes, edges):
        self.rows = np.array([i for i, n in enumerate(nodes) if n["node_type"] == "hydraulic_delay"], dtype=int)
        times, nominal, outlets, owners, fractions = [], [], [], [], []
        for i, row in enumerate(self.rows):
            seconds = nodes[row].get("delay_seconds")
            if type(seconds) not in (float, int) or not np.isfinite(seconds) or seconds <= 0:
                raise ValueError("hydraulic_delay 需要正的有限 delay_seconds")
            idx = np.flatnonzero(model.src == row)
            total = model.q[idx].sum()
            if not idx.size or not np.isfinite(total) or (idx.size > 1 and total == 0):
                raise ValueError("延迟节点须连接出口；多个出口需要正的额定总流量以确定分流比例")
            times.append(seconds/3600)
            nominal.append(total)
            outlets.extend(idx)
            owners.extend([i]*len(idx))
            fractions.extend([1.] if idx.size == 1 else model.q[idx]/total)
        self.tau = np.asarray(times)
        self.nominal = np.asarray(nominal)
        self.outlets = np.asarray(outlets, dtype=int)
        self.owners = np.asarray(owners, dtype=int)
        self.fractions = np.asarray(fractions)

        ids = [model.node_ids[row] for row in self.rows]
        links, drivers, gains = [], [], []
        for i, edge in enumerate(edges):
            if "flow_from_delay" not in edge:
                continue
            binding = edge["flow_from_delay"]
            if (not isinstance(binding, dict) or set(binding) != {"node_id", "gain"}
                    or binding["node_id"] not in ids or i in outlets):
                raise ValueError("flow_from_delay 须引用延迟节点，延迟节点自身出口已自动分流")
            gain = binding["gain"]
            if type(gain) not in (int, float) or not np.isfinite(gain):
                raise ValueError("flow_from_delay.gain 必须为有限数")
            links.append(i)
            drivers.append(ids.index(binding["node_id"]))
            gains.append(gain)
        self.links = np.asarray(links, dtype=int)
        self.drivers = np.asarray(drivers, dtype=int)
        self.gains = np.asarray(gains)

        # 对每个独立的延迟出流检查节点净流量的斜率。恒容池可有动态进出流。
        self.variable_volume = np.zeros(len(nodes), dtype=bool)
        for driver in range(len(self.rows)):
            slopes = np.zeros(len(edges))
            outlet = self.owners == driver
            linked = self.drivers == driver
            slopes[self.outlets[outlet]] = self.fractions[outlet]
            slopes[self.links[linked]] = self.gains[linked]
            self.variable_volume |= np.abs(model.net_flow(slopes)) > 1e-12

    def resolve(self, base, volumes):
        # 额定流量决定出口分流比；绑定边只叠加相对额定出流的增量。
        if np.any(volumes[self.rows] <= 0):
            raise ValueError("延迟节点的有效水量须为正")
        discharge = volumes[self.rows]/self.tau
        q = base.copy()
        q[self.outlets] = discharge[self.owners]*self.fractions
        q[self.links] += self.gains*(discharge-self.nominal)[self.drivers]
        if np.any(q < 0) or not np.isfinite(q).all():
            raise ValueError("延迟流量绑定产生负流量或非有限流量")
        return q
