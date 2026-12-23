"""Replay frozen hydraulic and formula transfers in a fresh process against the raw artifact."""
import hashlib
import json

import numpy as np
from .core import Model


def audit(payload, series):
    m = Model(payload)
    times = np.asarray(series["timestamps"])
    if not np.array_equal(times, m.times):
        raise ValueError("保存时间轴与冻结设置不符")
    rows = series["node_data"]
    state = np.array([[rows[id_][k] for k in (*m.names, "volume")] for id_ in m.node_ids]).transpose(2, 0, 1)
    edges, groups = payload["edges"], payload.get("formula_transfers", [])
    water = np.array([series["edge_data"][e["edge_id"]]["flow_rate"] for e in edges]).T
    stored = series.get("transfer_data", {})
    first, maxima = None, dict(water_m3_h=0., flow_m3_h=0.)
    flux_units = payload["component_schema"].get("flux_units")
    component_max = {}
    if flux_units:
        component_max = {k: dict(unit=flux_units[k], flux=0., pair=0., inventory=0.) for k in m.names}
    else:
        maxima.update(flux_g_h=0., pair_g_h=0., inventory_g_h=0.)
    if m.storage_rows.size:
        expected_volumes = m.storage_volumes(times)
        maxima["storage_m3"] = 0.
    fields = sum(len(g["edges"])*len(g["flux_g_h"]) for g in groups)
    transfer_cols = sorted({m.names.index(k) for g in groups for k in g["flux_g_h"]})
    active = np.zeros(m.initial[:, :-1].shape, dtype=bool)
    active[:, transfer_cols] = True
    active[m.storage_rows] = True
    active[m.boundary] = False
    for r in m.udm_rows:
        active[r.row, r.fixed] = False  # fixed concentrations exchange mass with an external reservoir
    entries = [(g, f, {col: np.array([stored[e["edge_id"]][m.names[col]] for e in g["edges"]]).T
                        for col, _ in f.outputs})
               for g, f in zip(groups, m.formula_groups)]
    def check(kind, delta, limit, describe, col=None):
        nonlocal first
        values = np.abs(delta)
        if not values.size:
            return
        if not np.isfinite(values).all():
            raise ValueError(f"{t:g} h {kind} 重放出现非有限值")
        if component_max and kind.endswith("_g_h"):
            kind = kind[:-4]
            columns = range(len(m.names)) if col is None else [col]
            for j in columns:
                row = component_max[m.names[j]]
                row[kind] = max(row[kind], float(np.max(values[:, j] if col is None else values)))
        else:
            maxima[kind] = max(maxima[kind], float(np.max(values)))
        if first is None and np.any(values > limit):
            loc = tuple(np.argwhere(values > limit)[0])
            first = dict(check=kind, time_h=float(t), error=float(values[loc]), **describe(loc))
            if component_max and "component" in first:
                first["unit"] = flux_units[first["component"]]
                if "saved_g_h" in first:
                    first["saved"] = first.pop("saved_g_h")
                    first["replayed"] = first.pop("replayed_g_h")
    for i, (t, y) in enumerate(zip(times, state)):
        if not np.isfinite(y).all() or np.min(y[:, -1]) <= 0 or np.min(y[:, :-1]) < -max(10*m.tol, 1e-9):
            raise ValueError(f"{t:g} h 节点状态无效")
        c, volume = y[:, :-1], y[:, -1:]
        rate_inputs = np.maximum(c, 0)
        rates = m.hydraulic_flows(y,t)
        q = water[i] if edges else np.empty(0)
        edge_loc = lambda at: {"edge":edges[at[0]]["edge_id"]}
        node_loc = lambda at: {"node":m.node_ids[at[0]]}
        check("flow_m3_h", q-rates, 1e-10*np.maximum(1, abs(rates)), edge_loc)
        incoming = np.bincount(m.dst, q, minlength=len(y))
        balance = m.net_flow(q)
        check("water_m3_h", np.where(m.constant_volume, balance, 0.), 1e-9*np.maximum(1, incoming), node_loc)
        if m.storage_rows.size:
            expected = expected_volumes[i]
            check("storage_m3", y[m.storage_rows, -1]-expected, 10*m.tol*(1+abs(expected)),
                  lambda at: {"node":m.node_ids[m.storage_rows[at[0]]]})
        if not entries and not m.storage_rows.size:
            continue
        # Independently reconstruct transport inventory from recorded water and mass edges.
        loads = q[:, None] * (m.a*c[m.src] + m.b)
        expected = np.zeros_like(c)
        np.add.at(expected, m.dst, loads)
        np.add.at(expected, m.src, -loads)
        for g, f, records in entries:
            net = np.zeros_like(c)
            f.apply(rate_inputs, net)
            debits = np.zeros_like(c)
            for col, recomputed in f.fluxes(rate_inputs):
                saved = records[col][i]
                check("flux_g_h", saved-recomputed, 1e-6+1e-12*abs(recomputed),
                      lambda at: {"edge":g["edges"][at[0]]["edge_id"], "component":m.names[col],
                                  "saved_g_h":float(saved[at[0]]), "replayed_g_h":float(recomputed[at[0]])}, col)
                np.add.at(debits[:, col], f.src, -saved)
                np.add.at(debits[:, col], f.dst, saved)
            expected += debits
            check("pair_g_h", debits-net, 1e-6+1e-12*abs(net),
                  lambda at: {"group":g["group_id"],"node":m.node_ids[at[0]],"component":m.names[at[1]]})
        dc = np.zeros_like(c)
        for reaction in m.reactions:
            reaction(rate_inputs, dc, volume)
        expected += dc*volume
        derivative = m.rhs(t, y.ravel()).reshape(y.shape)
        inventory = derivative[:, :-1]*volume + c*derivative[:, -1:]
        check("inventory_g_h", np.where(active, inventory-expected, 0), 1e-6,
              lambda at: {"node":m.node_ids[at[0]], "component":m.names[at[1]]})
    return dict(passed=first is None, points=len(times), interfaces=sum(len(g["edges"]) for g in groups),
                flux_series=fields, flux_values=fields*len(times), max_residual=maxima, first_error=first,
                **({"component_residuals": component_max} if component_max else {}))


def audit_files(job_file, artifacts):
    raw_job = job_file.read_bytes()
    job = json.loads(raw_job)
    raw = (artifacts / "jobs" / job["job_id"] / "time_series.json").read_bytes()
    series = json.loads(raw)
    if series["job_id"] != job["job_id"] or series["job_type"] != job["job_type"]:
        raise ValueError("重放产物与冻结任务身份不符")
    return dict(audit(job["payload"], series), job_sha256=hashlib.sha256(raw_job).hexdigest(),
                artifact_sha256="sha256:"+hashlib.sha256(raw).hexdigest())
