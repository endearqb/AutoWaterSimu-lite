"""Numerical boundaries and restart semantics independent of the adaptive solver's step choices."""
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
from numpy_core.core import NumericalStateError, integrate
from numpy_core.udm import divide, expression
from numpy_core.formula_transfer import FormulaTransfer
from numpy_core import GenericModel
from test_udm import case


class SignedInputs(unittest.TestCase):
    def test_scalars_and_arrays(self):
        b = np.array([-2., -1e-12, -1e-15, -0., 0., 1e-15, 1e-12, 2.])
        expected = [-.5, -1e12, -1e12, 1e12, 1e12, 1e12, 1e12, .5]
        np.testing.assert_array_equal(divide(1., b), expected)
        for value, want in zip(b, expected):
            self.assertEqual(divide(1., float(value)), want)
            self.assertEqual(expression("1 / b", {"b"})({"b": value}), want)
        self.assertTrue(np.isnan(divide(1, np.nan)))

    def test_transfer_definition_and_flux(self):
        m = GenericModel(case())
        spec = {"parameters": {}, "bindings": {}, "edge_parameters": ["k"],
                "definitions": [{"name": "a", "expr": "1/k"}],
                "edges": [{"edge_id": str(i), "source_node_id": m.node_ids[1],
                           "target_node_id": m.node_ids[2], "parameters": {"k": k}}
                          for i, k in enumerate([-2., -1e-18, 0., 2.])],
                "flux_g_h": {"A": "a+1/k"}}
        transfer = FormulaTransfer(spec, m)
        state = m.initial[:, :-1]
        np.testing.assert_array_equal(next(transfer.fluxes(state))[1], [-1., -2e12, 2e12, 1.])
        dm = np.zeros_like(state)
        transfer.apply(state, dm)
        np.testing.assert_array_equal(dm.sum(axis=0), 0.)

    def test_hydraulic_load_is_signed_other_inputs_are_protected(self):
        m = GenericModel(case())
        y = m.initial.copy()
        y[1, 0] = -2.
        seen = []
        m.transfers.append(lambda c, _dm: seen.append(c[1, 0]))
        dy = m.rhs(0, y.ravel()).reshape(y.shape)
        # R1 inlet 12 mg/L, Q/V = 0.2/h. Reaction k*S reads zero.
        self.assertAlmostEqual(dy[1, 0], .2*(12+2))
        self.assertEqual(seen, [0.])
        self.assertEqual(y[1, 0], -2.)


class Refinement(unittest.TestCase):
    def run_candidates(self, candidates, tol=1e-5):
        starts = []
        def solve(_fn, _span, y0, **kwargs):
            starts.append(y0.copy())
            y0[:] = 123.
            value, volume = candidates[len(starts)-1]
            if value is None:
                raise RuntimeError("test failure")
            return SimpleNamespace(t=kwargs["t_eval"], success=True, nfev=2,
                                   y=np.array([[1., value], [1., volume]]))
        with patch("numpy_core.core.solve_ivp", solve):
            try:
                return integrate(None, np.array([[1., 1.]]), np.array([0., 1.]), tol,
                                 method="BDF", refine=True, axes=(["R1"], ["A"], ["mg/L"]))
            finally:
                np.testing.assert_array_equal(starts, np.ones((len(starts), 2)))

    def test_discard_then_compare_two_fresh_rounds(self):
        result = self.run_candidates([(1., 1.), (-1., 1.), (1., 1.), (1.000001, 1.)])
        g = result.accuracy
        self.assertEqual([r["status"] for r in g["attempts"]], ["valid", "discarded", "valid", "valid"])
        self.assertNotIn("max_grid_fraction", g["attempts"][2])
        self.assertEqual(g["first_discarded"]["index"], 1)
        self.assertEqual(result.nfev, 8)
        self.assertEqual(result.state[-1, 0, 0], 1.000001)

    def test_unsafe_or_exhausted_candidates_never_return(self):
        for value, volume, kind, count in [(np.nan, 1., "nonfinite", 1), (np.inf, 1., "nonfinite", 1),
                                            (1., 0., "nonpositive_volume", 1), (-1., 1., "negative_concentration", 6)]:
            with self.subTest(kind=kind), self.assertRaises(NumericalStateError) as cm:
                self.run_candidates([(value, volume)] * count)
            self.assertEqual(cm.exception.issue["kind"], kind)
            self.assertEqual(len(cm.exception.accuracy["attempts"]), count)

    def test_solver_failure_and_limits(self):
        for values, tol, reason in [([(-1., 1.), (None, 1.)], 1e-5, "integration_failed"),
                                     ([(1., 1.)], 1e-16, "precision_limit"),
                                     ([(v, 1.) for v in range(7)], 1e-5, "refinement_limit")]:
            with self.subTest(reason=reason), self.assertRaises(RuntimeError) as cm:
                self.run_candidates(values, tol)
            self.assertEqual(cm.exception.accuracy["reason"], reason)
