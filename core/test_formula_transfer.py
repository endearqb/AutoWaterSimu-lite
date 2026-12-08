"""通用边两端守恒，JSON 通量表达式决定运动方向及搬运的组分。"""
import json
from pathlib import Path
import unittest
import numpy as np
from numpy_core import GenericModel


class FormulaTransferTest(unittest.TestCase):
    def test_shared_source_and_signed_flux(self):
        job = json.loads((Path(__file__).parent/"cases/udm_formula_loop.json").read_bytes())
        p = job["payload"]
        p["formula_transfers"] = [{
            "parameters":{"k":2.}, "bindings":{"a":{"at":"source","weights":{"X_i":1.}},
                                                "b":{"at":"target","weights":{"X_i":1.}}},
            "flux_g_h":{"X_i":"k*(a-b)"},
            "edges":[{"edge_id":"f2","source_node_id":"L1","target_node_id":"L2"},
                     {"edge_id":"f3","source_node_id":"L1","target_node_id":"L3"}]}]
        model = GenericModel(p)
        c = model.initial[:,:-1].copy()
        idx = [model.node_ids.index(k) for k in ("L1","L2","L3")]
        col = model.names.index("X_i")
        c[idx,col] = [10,5,13]
        delta = np.zeros_like(c)
        model.transfers[0](c,delta)
        np.testing.assert_array_equal(delta[idx,col],[-4,10,-6])
        np.testing.assert_array_equal(delta.sum(axis=0),0.)
        self.assertEqual(np.count_nonzero(delta),3)
