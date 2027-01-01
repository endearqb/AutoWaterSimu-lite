"""Passive intensive states share water hydraulics, never material ledgers."""
import unittest
import numpy as np
from numpy_core import GenericModel
from numpy_core.core import NumericalStateError
from numpy_core.transport_audit import audit


def case(*, cp=False, outflow=4., inflow=True):
    def node(key, kind, temp):
        fields = {"volume_mode": "variable" if outflow != (4 if inflow else 0) else "fixed"} if kind == "tank" else {}
        return dict(node_id=key, node_type=kind, is_inlet=kind == "input", is_outlet=kind == "output",
                    initial_volume=4., initial_concentrations={"cold": 273.15+temp, "C": 8., "residence": 0.}, **fields)

    def edge(a, b, q):
        return dict(edge_id=a+b, source_node_id=a, target_node_id=b, flow_rate=q)

    heat = dict(quantity_class="intensive", quantity="temperature", unit="°C", range=dict(min=-5., max=32.),
                mixing_weight="flow", conversion=dict(offset=273.15, scale=1), source_per_h=0.)
    if cp:
        heat.update(mixing_weight="specific_heat", specific_heat=dict(value=4180., unit="J/(kg·K)", source="lab"))
    age = dict(quantity_class="intensive", quantity="water_age", unit="h",
               mixing_weight="flow", conversion=dict(offset=0., scale=1), source_per_h=1.)
    return dict(schema_version="simulation_input.v2", job_type="simulation.material_balance.v1",
                component_schema=dict(components=["cold", "C", "residence"], unit="mg/L",
                                      units=dict(cold="K", C="mg/L", residence="h"),
                                      authored_units=dict(cold="°C", C="mg/L", residence="h"), flux_units=dict(C="g/h"),
                                      quantity_classes=dict(cold=heat, residence=age)),
                parameters=dict(hours=24, steps_per_hour=2, solver_method="bdf_sparse", tolerance=1e-7),
                nodes=[node("A", "input", 10), node("B", "input", 30), node("M", "tank", -5), node("O", "output", 0)],
                edges=[edge("A", "M", 1.*inflow), edge("B", "M", 3.*inflow), edge("M", "O", outflow)])


def artifact(m, r):
    return dict(timestamps=r.times.tolist(),
                node_data={k: {c: r.state[:, i, j].tolist() for j, c in enumerate([*m.names, "volume"])}
                           for i, k in enumerate(m.node_ids)},
                edge_data={k: {"flow_rate": np.full(len(r.times), m.q[i]).tolist()} for i, k in enumerate(m.edge_ids)})


class IntensiveTests(unittest.TestCase):
    def test_heat_and_age_analytic_and_mixing_replay(self):
        for cp in (False, True):
            p = case(cp=cp)
            m = GenericModel(p)
            r = m.solve()
            np.testing.assert_allclose(r.state[:, 2, 0]-273.15, 25-30*np.exp(-r.times), atol=2e-6)
            np.testing.assert_allclose(r.state[:, 2, 2], 1-np.exp(-r.times), atol=2e-7)
            np.testing.assert_allclose(r.state[-1, 2, :3], [298.15, 8, 1], rtol=1e-7)
            out = artifact(m, r)
            a = audit(p, out)
            self.assertTrue(a["passed"], a)
            self.assertEqual(set(a["mixing_residuals"]), {"cold", "residence"})
            self.assertEqual(set(a["component_residuals"]), {"C"})
            self.assertEqual(a["component_residuals"]["C"]["unit"], "g/h")
            out["node_data"]["O"]["cold"][2] += 1
            self.assertFalse(audit(p, out)["passed"])
            out = artifact(m, r)
            out["node_data"]["B"]["residence"][3] += 1
            self.assertFalse(audit(p, out)["passed"])

    def test_delay_split_and_two_residence_times(self):
        # A one-hour hydraulic delay sends 3/4 to a second one-hour tank.
        # The remaining stream bypasses it before recombination at the outlet.
        p = case()
        p["parameters"].update(solver_method="scipy_solver", tolerance=1e-10)
        delay = p["nodes"][2]
        del delay["volume_mode"]
        delay.update(node_type="hydraulic_delay", delay_seconds=3600)
        p["nodes"].append(dict(node_id="T", node_type="tank", is_inlet=False, is_outlet=False,
                               initial_volume=3., initial_concentrations=dict(delay["initial_concentrations"])))
        p["edges"][2]["flow_rate"] = 1.
        p["edges"].extend([dict(edge_id="MT", source_node_id="M", target_node_id="T", flow_rate=3.),
                           dict(edge_id="TO", source_node_id="T", target_node_id="O", flow_rate=3.,
                                flow_from_delay=dict(node_id="M", gain=.75))])
        m = GenericModel(p)
        r = m.solve()
        t = r.times
        decay = np.exp(-t)
        np.testing.assert_allclose(r.state[:, 4, 0]-273.15, 25-30*(1+t)*decay, atol=4e-6)
        np.testing.assert_allclose(r.state[:, 4, 2], 2-(2+t)*decay, atol=5e-7)
        np.testing.assert_allclose(r.state[:, 3, 2], 1.75-(1.75+.75*t)*decay, atol=5e-7)
        self.assertTrue(audit(p, artifact(m, r))["passed"])

    def test_all_intensive_has_no_mass_residuals(self):
        p = case(outflow=3)
        schema = p["component_schema"]
        schema["components"].remove("C")
        for key in ("units", "authored_units", "flux_units"):
            del schema[key]["C"]
        for n in p["nodes"]:
            del n["initial_concentrations"]["C"]
        m = GenericModel(p)
        a = audit(p, artifact(m, m.solve()))
        self.assertTrue(a["passed"], a)
        self.assertEqual(set(a["mixing_residuals"]), {"cold", "residence"})
        self.assertNotIn("component_residuals", a)
        self.assertFalse(any(k.endswith("_g_h") for k in a["max_residual"]))

    def test_stagnant_and_variable_volume(self):
        r = GenericModel(case(inflow=False, outflow=0)).solve()
        np.testing.assert_allclose(r.state[:, 2, 0], 268.15)
        np.testing.assert_allclose(r.state[:, 2, 2], r.times)
        p = case(outflow=0)
        m = GenericModel(p)
        r = m.solve()
        # V(t)=4+4t, no losses. d(V*age)/dt = V, d(V*T)/dt = 4*Tin.
        np.testing.assert_allclose(r.state[:, 2, 2], (r.times+r.times**2/2)/(1+r.times), atol=2e-6)
        np.testing.assert_allclose(r.state[:, 2, 0]-273.15, (25*r.times-5)/(1+r.times), atol=2e-6)
        self.assertTrue(audit(p, artifact(m, r))["passed"])

    def test_unsupported_declarations_do_not_become_materials(self):
        for mutate in (
            lambda p: p.update(schema_version="simulation_input.v1"),
            lambda p: p["component_schema"].pop("quantity_classes"),
            lambda p: p["component_schema"]["flux_units"].pop("C"),
            lambda p: p["component_schema"]["flux_units"].update(cold="g/h"),
            lambda p: p["component_schema"]["units"].update(cold="°C"),
            lambda p: p["component_schema"]["quantity_classes"]["cold"].update(conversion=dict(offset=0, scale=1)),
            lambda p: p["component_schema"]["quantity_classes"]["cold"].update(mixing_weight="specific_heat"),
            lambda p: p["component_schema"]["quantity_classes"]["residence"].update(source_per_h=0),
            lambda p: p["component_schema"]["quantity_classes"]["residence"].update(source_per_h=True),
            lambda p: p["component_schema"]["quantity_classes"]["cold"]["conversion"].update(scale=True),
            lambda p: p["component_schema"]["quantity_classes"]["residence"].update(range={"max": -1}),
            lambda p: p["nodes"][0]["initial_concentrations"].update(cold=260.),
            lambda p: p["edges"][0].update(concentration_transform={"cold": dict(a=1., b=2.)}),
        ):
            p = case()
            mutate(p)
            with self.assertRaises(ValueError):
                GenericModel(p)

    def test_range_failure_has_declared_units_and_position(self):
        p = case()
        p["component_schema"]["quantity_classes"]["residence"]["range"] = {"max": .5}
        with self.assertRaises(NumericalStateError) as err:
            GenericModel(p).solve()
        issue = err.exception.issue
        self.assertEqual(issue["kind"], "above_range")
        self.assertEqual((issue["node_id"], issue["index"], issue["threshold"], issue["unit"]), ("M", 2, .5, "h"))
        self.assertEqual(sum(a["status"] == "discarded" for a in err.exception.accuracy["attempts"]), 0)
