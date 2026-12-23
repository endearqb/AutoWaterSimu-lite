"""Command-line entry for shipped NumPy jobs, including historical template jobs."""
import argparse
import json
import platform
import sys
from pathlib import Path

import numpy as np
import scipy

# worker_entry uses run_path, while this file may also be executed directly.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from numpy_core import Model
from numpy_core.core import NumericalStateError
from numpy_core.reaction_backend import build_reactions
from numpy_forward import solve, version


def legacy_driver(payload):
    if payload.get("metadata", {}).get("benchmark") in {
        "bsm1_open_steady", "bsm1_open_dry", "bsm1_open_rain", "bsm1_open_storm"
    }:
        import numpy_legacy
        return numpy_legacy
    return None


def reaction_points(points):
    # Points from different runs or component schemas retain their original response positions.
    groups = {}
    for index, point in enumerate(points):
        groups.setdefault(tuple(point["names"]), []).append((index, point))
    rates = [None] * len(points)
    for names, group in groups.items():
        nodes = [(row, point["node"]) for row, (_, point) in enumerate(group)]
        _, reactions = build_reactions(nodes, names)
        c = np.asarray([point["concentrations"] for _, point in group], dtype=np.float64)
        if c.shape != (len(group), len(names)):
            raise ValueError("反应点的浓度列与组分不匹配")
        volumes = np.array([[point.get("volume", point["node"].get("initial_volume", 1))]
                            for _, point in group], dtype=np.float64)
        c = np.maximum(c, 0)
        change = np.zeros_like(c)
        for reaction in reactions:
            reaction(c, change, volumes)
        for row, (index, point) in enumerate(group):
            rates[index] = float(change[row, names.index(point["component"])])
    return rates


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-input", type=Path)
    parser.add_argument("--self-check", action="store_true")
    parser.add_argument("--run-job", type=Path)
    parser.add_argument("--weather-reference", type=Path)
    parser.add_argument("--audit-job", type=Path)
    parser.add_argument("--reaction-point", action="store_true")
    parser.add_argument("--reaction-series", action="store_true")
    parser.add_argument("--artifact-dir", type=Path)
    parser.add_argument("--adapter-validation-mode", choices=["strict"])
    args = parser.parse_args()
    if args.reaction_point:
        print(json.dumps(reaction_points(json.load(sys.stdin)), allow_nan=False))
        return
    if args.reaction_series:
        from numpy_core.udm import NodeReaction
        out = []
        for point in json.load(sys.stdin):
            names, node = point["names"], point["node"]
            # One evaluation serves every requested component, e.g. all terms of a composite.
            columns = [names.index(k) for k in point["components"]]
            reaction = NodeReaction(0, node, names)
            rows = []
            # Each saved state is evaluated like Model.rhs and split by process: [process][component].
            for c, v in zip(point["concentrations"], point["volumes"]):
                state = np.maximum(np.array([c], dtype=np.float64), 0)
                rows.append(reaction.process_changes(state, np.array([[v]], dtype=np.float64))[:, columns].tolist())
            out.append(rows)
        print(json.dumps(out, allow_nan=False))
        return
    if args.weather_reference:
        from numpy_weather_reference import evaluate
        print(json.dumps(evaluate(args.weather_reference, Path(sys.argv[0]).resolve().parent.parent / "lib"), allow_nan=False))
        return
    if args.audit_job:
        from numpy_core.transport_audit import audit_files
        print(json.dumps(audit_files(args.audit_job, args.artifact_dir), allow_nan=False))
        return
    if args.self_check:
        from scipy.integrate import solve_ivp
        probe = solve_ivp(lambda t, y: -y, (0, 1), [1.0], method="LSODA", atol=1e-9, rtol=1e-9)
        if not probe.success or abs(probe.y[0, -1] - np.exp(-1)) > 1e-7:
            raise RuntimeError("NumPy/SciPy 积分自检失败")
        if args.check_input:
            try:
                payload = json.loads(args.check_input.read_bytes())
                driver = legacy_driver(payload)
                model = Model(payload, initial_roundoff=1e-9 if driver else 0.)
                rates = driver.check(payload, model) if driver else model.rhs(0, model.initial.ravel())
                if not np.isfinite(rates).all():
                    raise ValueError("初始通量或反应速率非有限")
            except (ValueError, KeyError, TypeError, ArithmeticError) as error:
                print(json.dumps({"input_error": str(error)[:400]}))
                return
        print(json.dumps({"engine": "numpy", "worker_version": version(), "python": platform.python_version(),
                          "numpy": np.__version__, "scipy": scipy.__version__}))
        return
    job = json.loads(args.run_job.read_bytes())
    try:
        output = solve(job, args.artifact_dir, legacy_driver(job["payload"]))
    except (ValueError, TypeError, KeyError, ArithmeticError, RuntimeError, OSError) as error:
        output = dict(schema_version="compute_result.v1", job_id=job["job_id"], job_type=job["job_type"],
                      status="failed", artifacts=[], data={}, summary={"error_message": str(error)[:400],
                          **({"grid_accuracy": error.accuracy, "nfev": error.accuracy["nfev"],
                              "solver_method": "BDF"} if hasattr(error, "accuracy") else {}),
                          **({"numerical_issue": error.issue} if isinstance(error, NumericalStateError) else {})},
                      quality={"data_quality": "failed", "warnings": []},
                      runtime_audit={"engine": "numpy", "model_runs": [], "fallback_used": False, "timings_ms": {}})
    print(json.dumps(output, allow_nan=False))
    sys.exit(0 if output["status"] == "succeeded" else 1)


if __name__ == "__main__":
    main()
