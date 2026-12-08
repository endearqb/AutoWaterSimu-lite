"""独立行为校验；可在没有 Torch 的环境执行。"""
import copy
import json
from pathlib import Path
import unittest

import numpy as np
from numpy_core import Model

CASES = Path(__file__).resolve().parent / "cases"


def load(case):
    return json.loads((CASES / (case + ".json")).read_text())["payload"]


class CoreTests(unittest.TestCase):
    def test_variable_volume_dilution(self):
        # 10 m³ 初始零浓度；只进不出，C(t) = Qin·Cin·t/(V0+Qin·t)。
        p = load("asm1")
        n = p["nodes"][1]
        n["node_type"] = "tank"
        del n["asm1_parameters"]
        n["initial_concentrations"] = dict.fromkeys(n["initial_concentrations"], 0.)
        p["edges"].pop()
        r = Model(p).solve()
        np.testing.assert_allclose(r.state[:,1,-1], 10 + 10*r.times)
        np.testing.assert_allclose(r.state[:,1,0], 15*r.times/(1+r.times), atol=2e-5)
        np.testing.assert_array_equal(r.state[:,0,0], 15)

    def test_particle_composition_and_split(self):
        m = Model(load("takacs_particles"))
        s = m.settler
        c = m.initial[:,:-1].copy()
        f = s.flux(c)
        x = c[s.rows] @ s.weights
        # 初始各层 TSS 相同，两个非单位系数、层组成不同；TSS 通量应完全相同。
        np.testing.assert_allclose(x, 1000)
        np.testing.assert_allclose(f @ s.weights, s.area*s.vmax*1000)
        np.testing.assert_allclose(f[:,0]/f[:,1], c[s.rows[:-1],0]/c[s.rows[:-1],1])
        np.testing.assert_array_equal(f[:,2], 0)
        c[s.rows[3], :2] = 0
        np.testing.assert_array_equal(s.flux(c)[3], 0)
        # 低浓度分支采用 <=，且从进水层向下始终取两层最小值。
        m = Model(load("takacs10"))
        c = m.initial[:,:-1].copy()
        c[m.settler.rows[0],0] = 2000
        m.settler.xt = 1000
        self.assertGreater(m.settler.flux(c)[0,0], m.settler.flux(c)[1,0])
        m.settler.xt = 999
        self.assertAlmostEqual(m.settler.flux(c)[0,0], m.settler.flux(c)[1,0])

    def test_missing_interface_and_segments_rejected(self):
        p = load("takacs10")
        missing = copy.deepcopy(p)
        missing["transfer_edges"].pop()
        with self.assertRaises(ValueError):
            Model(missing)
        p["time_segments"] = [{"end_hour": 1}]
        with self.assertRaises(ValueError):
            Model(p)

    def test_asm_column_order_and_fixed_oxygen(self):
        p = load("asm1")
        model = Model(p)
        a = model.solve()
        p["component_schema"]["components"].reverse()
        b = Model(p).solve()
        np.testing.assert_allclose(a.state[:,:,:-1], b.state[:,:,-2::-1], atol=1e-10)
        np.testing.assert_array_equal(a.state[:,1,5], .5)
        self.assertNotEqual(a.state[0,1,6], a.state[-1,1,6])


if __name__ == "__main__":
    unittest.main()
