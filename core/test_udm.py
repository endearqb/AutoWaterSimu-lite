"""独立矩阵指数解核验两池四个反应过程，以及固定组分和公式校验。"""
import json
from pathlib import Path
import unittest

import numpy as np
from scipy.linalg import expm
from numpy_core import GenericModel


def case():
    return json.loads((Path(__file__).parent/"cases/udm_series.json").read_text())["payload"]


class UDMTests(unittest.TestCase):
    def test_two_node_solution(self):
        result = GenericModel(case()).solve()
        # 按全局 A/B/C 手写两个连续搅拌槽的线性方程，第七列乘常数 1。
        rhs = np.zeros((7, 7))
        rhs[:3, :3] = [[-.6, 0, 0], [.4, -.3, 0], [0, .1, -.2]]
        rhs[:3, 6] = [2.4, 0, 0]
        rhs[3:6, :3] = .2 * np.eye(3)
        rhs[3:6, 3:6] = [[-.2, .3, 0], [0, -.5, .25], [0, 0, -.45]]
        initial = [6, 3, 1, 1, 2, 4, 1]
        expected = [(expm(rhs*t) @ initial)[:6] for t in result.times]
        np.testing.assert_allclose(result.state[:, 1:3, :3].reshape(-1,6), expected, atol=1e-8, rtol=0)

    def test_nonlinear_rates_share_state_and_parameterized_stoichiometry(self):
        p = case()
        node = p["nodes"][1]
        node["udm_parameter_values"].update(K=2, yield_factor=.8)
        node["udm_processes"][0]["rate_expr"] = "clip(k*S/(K+S), 0, 1)"
        model = GenericModel(p)
        dy = model.rhs(0., model.initial.ravel()).reshape(model.initial.shape)
        # R1 初值 (6,3,1)，两条速率均为 0.3；第一条生成中间体的产率为 0.8。
        np.testing.assert_allclose(dy[1,:3], [1.2-.3, -.6+.8*.3-.3, -.2+.3])

    def test_fixed_local_component_freezes_transport_and_reaction(self):
        p = case()
        p["nodes"][2]["udm_model_snapshot"] = {"components":[{"name":"S","is_fixed":True}]}
        r = GenericModel(p).solve()
        np.testing.assert_array_equal(r.state[:, 2, 2], 4.)

    def test_invalid_rate_and_target(self):
        for field, value in [("rate_expr","k*unknown"), ("rate_expr","S.real"),
                             ("stoich", {"unknown": 1})]:
            with self.subTest(value=value):
                p = case()
                p["nodes"][1]["udm_processes"][0][field] = value
                with self.assertRaises(ValueError):
                    GenericModel(p)
