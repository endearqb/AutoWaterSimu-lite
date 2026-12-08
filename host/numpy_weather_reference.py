"""Evaluate an already-computed authored run from its independently frozen parent sample."""
import hashlib
import json
from pathlib import Path

import numpy as np
from numpy_core import GenericModel
from numpy_core.bsm1_dry import WeatherPlant, tss


def evaluate(job_file, lib=None):
    if lib is None:
        lib = Path(__file__).resolve().parent.parent / "lib"
    reference_input = job_file.with_name("reference-input.json").read_bytes()
    inp = json.loads(reference_input)
    job = json.loads(job_file.read_bytes())
    seed = job["metadata"]["continuation"]
    parent, roles, weather = inp["parent"], inp["roles"], inp["weather"]
    if parent["seed"] != seed:
        raise ValueError("逐组分参考初态与冻结的父点不符")
    standard = json.loads((lib / "bsm1-steady.json").read_bytes())["plant"]
    model = GenericModel(standard, reaction_backend="python")
    file = {"dry":"Inf_dry_2006.txt", "rain":"Inf_rain_2006.txt", "storm":"Inf_strm_2006.txt"}[weather]
    path = lib / "inflows" / file
    forcing_hash = hashlib.sha256(path.read_bytes()).hexdigest()
    if forcing_hash != job["payload"]["hydraulics"]["inlets"][0]["forcing"]["source"]["sha256"]:
        raise ValueError("逐组分参考使用的进水文件不匹配")
    nodes = {n["id"]: n for n in parent["nodes"]}
    ordered = [nodes[roles[k]] for k in model.node_ids]
    initial = np.array([[*(n["concentrations"][k] for k in model.names),n["volume"]] for n in ordered])
    plant = WeatherPlant(False, np.loadtxt(path, skiprows=1)[:,1:], model, standard["edges"], initial)
    result, _ = plant.trajectory(1e-9, .05)
    effluent = result.state[:,plant.l[0],:-1]
    return dict(weather=weather, input_sha256=hashlib.sha256(reference_input).hexdigest(), roles=roles, parent_run_id=seed["run_id"], state_sha256=seed["state_sha256"],
                forcing_sha256=forcing_hash, curve=np.column_stack((effluent[:,model.names.index("S_NH")],
                                                                   tss(effluent))).tolist())
