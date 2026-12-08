"""独立解析解覆盖多股混合、流量和浓度同时变化，以及延迟出口分流。"""
from copy import deepcopy
import json
from pathlib import Path
import unittest

import numpy as np

from numpy_core import GenericModel, Model


def step_case(seconds=360):
    def node(name, kind, volume, a, b):
        return dict(node_id=name, node_type=kind, initial_concentrations=dict(A=a, B=b),
                    initial_volume=volume, is_inlet=kind=="input", is_outlet=kind=="output")

    def edge(name, src, dst, q):
        return dict(edge_id=name, source_node_id=src, target_node_id=dst, flow_rate=q)

    delay = node("D", "hydraulic_delay", 6*seconds/3600, 4, 20)
    delay["delay_seconds"] = seconds
    onward = edge("onward", "tank", "eff", 8)
    onward["flow_from_delay"] = dict(node_id="D", gain=2/3)
    return dict(schema_version="simulation_input.v1", job_type="simulation.material_balance.v1",
                component_schema=dict(components=["A", "B"], unit="mg/L"),
                parameters=dict(hours=1, steps_per_hour=100, solver_method="scipy_solver", tolerance=1e-10),
                nodes=[node("in1", "input", 1, 10, 0), node("in2", "input", 1, 4, 12),
                       delay, node("tank", "tank", 3, 2, 1), node("eff", "output", 1, 0, 0)],
                edges=[edge("a", "in1", "D", 8), edge("b", "in2", "D", 4),
                       edge("two_thirds", "D", "tank", 8), edge("third", "D", "eff", 4), onward])


class HydraulicDelayTests(unittest.TestCase):
    def test_flow_and_each_load_follow_first_order_step(self):
        for seconds in [360, 8.64]:
            with self.subTest(seconds=seconds):
                m = GenericModel(step_case(seconds))
                run = m.solve()
                tau = seconds/3600
                decay = np.exp(-run.times/tau)
                q = 12+(6-12)*decay
                # 两股进水合计负荷 [96,48]，初始延迟出口负荷 [24,120]。
                load = np.array([96, 48]) + decay[:, None]*np.array([-72, 72])
                np.testing.assert_allclose(run.state[:, 2, -1], tau*q, atol=5e-9, rtol=1e-8)
                np.testing.assert_allclose(run.state[:, 2, :-1], load/q[:, None], atol=2e-8)
                np.testing.assert_allclose(run.state[:, 3, -1], 3, atol=1e-12)
                for y in run.state[::10]:
                    flow = m.hydraulic_flows(y)
                    np.testing.assert_allclose(flow[[2, 3, 4]], y[2,-1]/tau*np.array([2/3,1/3,2/3]))
                    dy = m.rhs(0, y.ravel()).reshape(y.shape)
                    dm = dy[:, :-1]*y[:, -1:] + y[:, :-1]*dy[:, -1:]
                    np.testing.assert_allclose(dm[2:4].sum(axis=0),
                        [96, 48] - flow[3]*y[2,:-1] - flow[4]*y[3,:-1], atol=1e-10)

    def test_multiple_delay_nodes_keep_their_own_states(self):
        p = step_case()
        p['nodes'][3].update(node_type='hydraulic_delay', delay_seconds=1800)
        del p['edges'][-1]['flow_from_delay']
        m = GenericModel(p)
        q = m.hydraulic_flows(m.initial)
        np.testing.assert_allclose(q[[2,3,4]], [4,2,6])
        state = m.initial.copy()
        state[3,-1] = 5
        np.testing.assert_allclose(m.hydraulic_flows(state)[[2,3,4]], [4,2,10])

    def test_one_outlet_can_have_zero_nominal_flow(self):
        p = step_case()
        p["edges"].pop(3)
        p["edges"][2]["flow_rate"] = 0
        p["edges"][-1].update(flow_rate=0, flow_from_delay=dict(node_id="D", gain=1))
        m = GenericModel(p)
        np.testing.assert_allclose(m.hydraulic_flows(m.initial), [8, 4, 6, 6])

    def test_settler_uses_actual_flows_for_two_feeds(self):
        path = Path(__file__).parent/"cases/takacs_particles.json"
        p = json.loads(path.read_text())["payload"]
        d = deepcopy(p["nodes"][0])
        d.update(node_id="D", node_type="hydraulic_delay", is_inlet=False, initial_volume=9, delay_seconds=360)
        p["nodes"].append(d)
        p["edges"][0]["flow_rate"] = 90
        p["edges"].extend([dict(edge_id="in_D", source_node_id="feed", target_node_id="D", flow_rate=90),
                           dict(edge_id="from_D", source_node_id="D", target_node_id="L6", flow_rate=90)])
        for edge in p["edges"]:
            if edge["edge_id"].startswith("up_") or edge["edge_id"] == "effluent_edge":
                edge["flow_from_delay"] = dict(node_id="D", gain=1)
        m = Model(p)
        s = m.settler
        y = m.initial.copy()
        y[-1, -1] = 10.8  # 第二股出流从 90 增至 108 m³/h。
        y[-1, 0] = 9000
        y[s.rows, 0] = 4000
        c = y[:, :-1]
        q = m.hydraulic_flows(y)
        # 把两股入口都替换为实际混合浓度，此时参考沉降与两股各自的水量无关。
        mixed = c.copy()
        mixed[s.feed_src] = np.average(c[s.feed_src], axis=0, weights=[90, 108])
        flux = s.flux(mixed)
        self.assertGreater(np.max(np.abs(flux-s.flux(c))), 1e-4)
        expected = np.zeros_like(c)
        np.add.at(expected, m.dst, q[:, None]*c[m.src])
        np.add.at(expected, m.src, -q[:, None]*c[m.src])
        expected[s.rows[:-1]] -= flux
        expected[s.rows[1:]] += flux
        dy = m.rhs(0, y.ravel()).reshape(y.shape)
        np.testing.assert_allclose(dy[s.rows, :-1]*y[s.rows, -1:], expected[s.rows])
        del p["edges"][1]["flow_from_delay"]
        with self.assertRaisesRegex(ValueError, "恒容"):
            Model(p)

    def test_invalid_configurations(self):
        for value in [0, -1, float('nan'), True, '8.64', None]:
            p = step_case()
            p['nodes'][2]['delay_seconds'] = value
            with self.subTest(seconds=value), self.assertRaises(ValueError):
                GenericModel(p)
        p = step_case()
        for binding in [dict(node_id='tank', gain=1), dict(node_id='D', gain=float('inf')),
                        dict(node_id='D'), None]:
            candidate = deepcopy(p)
            candidate['edges'][-1]['flow_from_delay'] = binding
            with self.subTest(binding=binding), self.assertRaises(ValueError):
                GenericModel(candidate)
        p['edges'][2]['flow_rate'] = p['edges'][3]['flow_rate'] = 0
        with self.assertRaises(ValueError):
            GenericModel(p)
