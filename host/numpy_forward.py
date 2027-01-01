"""Serialize the packaged CPU core into the same frozen result contract as the worker."""
import hashlib
import json
import platform
from datetime import datetime, timezone

import numpy as np
import scipy
from numpy_core import Model


def version():
    return f"numpy/{np.__version__} scipy/{scipy.__version__} python/{platform.python_version()}"


def solve(job, directory, compatibility=None):
    if job["metadata"]["engine_version"] != version():
        raise ValueError("计算环境已改变，请重新预检")
    model = Model(job["payload"], initial_roundoff=1e-9 if compatibility else 0.)
    flows = None
    if compatibility:
        result, flows = compatibility.trajectory(job["payload"], model)
        method = "BDF"
    else:
        result = model.solve()
        method = "BDF" if model.method == "bdf_sparse" or (model.method == "scipy_solver" and model.delay.rows.size) else "LSODA"
        if model.flow_program is not None:
            flows = np.array([model.hydraulic_flows(state, t) for t, state in zip(result.times, result.state)])
    if job["metadata"].get("continuation"):
        # Outlet samples are algebraic, computed from their actual upstream connections.
        # Keep fixed exchange reservoirs (without a hydraulic inlet) at their prescribed value.
        prescribed = set()
        for group in model.formula_groups:
            prescribed.update(group.src)
            prescribed.update(group.dst)
            for _, rows, _ in group.inputs:
                prescribed.update(np.atleast_1d(rows))
        for i, kind in enumerate(model.node_types):
            incoming = np.flatnonzero(model.dst == i)
            if kind != "output" or not incoming.size or i in prescribed:
                continue
            q = flows[:, incoming] if flows is not None else np.broadcast_to(model.q[incoming], (len(result.times), len(incoming)))
            concentrations = result.state[:, model.src[incoming], :-1] * model.a[incoming] + model.b[incoming]
            total = q.sum(axis=1)
            moving = total > 0
            mixed = (q[:, :, None] * concentrations).sum(axis=1)[moving] / total[moving,None]
            if model.intensive:
                # Intensive outlets were already evaluated in the kernel.
                mixed[:, list(model.intensive)] = result.state[moving, i, :-1][:, list(model.intensive)]
            result.state[moving, i, :-1] = mixed
    node_data = {
        name: {key: result.state[:, i, j].tolist() for j, key in enumerate([*model.names, "volume"])}
        for i, name in enumerate(model.node_ids)
    }
    timestamps = result.times.tolist()
    edge_data = {
        edge["edge_id"]: {"flow_rate": flows[:, i].tolist() if flows is not None else [edge["flow_rate"]] * len(timestamps)}
        for i, edge in enumerate(job["payload"]["edges"])
    }
    identity = {"job_id": job["job_id"], "job_type": job["job_type"]}
    series = dict(identity, schema_version="material_balance_time_series.v1", timestamps=timestamps,
                  node_data=node_data, edge_data=edge_data, segment_markers=[], parameter_change_events=[])
    if model.formula_groups:
        series["transfer_data"] = {}
        for spec, transfer in zip(job["payload"]["formula_transfers"], model.formula_groups):
            rows = [{k: [] for k in spec["flux_g_h"]} for _ in spec["edges"]]
            for state in result.state:
                for col, rates in transfer.fluxes(np.maximum(state[:, :-1], 0)):
                    for row, rate in zip(rows, rates):
                        row[model.names[col]].append(float(rate))
            series["transfer_data"].update((e["edge_id"], row) for e, row in zip(spec["edges"], rows))
    raw = json.dumps(series, allow_nan=False, separators=(",", ":")).encode()
    key = f"jobs/{job['job_id']}/time_series.json"
    target = directory / key
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(raw)
    artifact = dict(schema_version="artifact.v1", job_id=job["job_id"], artifact_id="art_"+job["job_id"],
                    artifact_type="material_balance.time_series", content_type="application/json",
                    storage_provider="local_fs", object_key=key, size_bytes=len(raw),
                    checksum="sha256:"+hashlib.sha256(raw).hexdigest(), created_at=datetime.now(timezone.utc).isoformat())
    family = job["payload"]["runtime_options"].get("model_family", "material_balance")
    return dict(identity, schema_version="compute_result.v1", status="succeeded", artifacts=[artifact], data={},
                quality={"data_quality": "simulated", "warnings": []},
                summary={"total_steps": len(timestamps), "solver_method": method, "nfev": result.nfev,
                         **({"grid_accuracy": result.accuracy} if result.accuracy else {})},
                runtime_audit={"engine": "numpy", "worker_version": version(), "device": "cpu", "dtype": "float64",
                               "adapter_validation_mode": "strict", "fallback_used": False, "timings_ms": {},
                               "model_runs": [{"model_key": family, "job_id": job["job_id"]}]})
