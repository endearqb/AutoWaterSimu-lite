"""Compatibility adapter for previously distributed proportional-settler template runs."""
import numpy as np
from numpy_core.bsm1_dry import WeatherPlant, HOURS, TOL


def weather(payload, model):
    metadata = payload["metadata"]
    if not np.array_equal(model.times, HOURS) or model.tol != TOL or metadata["max_step_h"] != .05:
        raise ValueError("标准天气工况需要 336 h、15 分钟采样和指定积分容差")
    return WeatherPlant(True, metadata["forcing"], model, payload["edges"], model.initial)


def trajectory(payload, model):
    if payload["metadata"]["benchmark"] == "bsm1_open_steady":
        return model.solve(sparse_bdf=True), None
    return weather(payload, model).trajectory(model.tol, payload["metadata"]["max_step_h"])


def check(payload, model):
    if payload["metadata"]["benchmark"] == "bsm1_open_steady":
        return model.rhs(0, model.initial.ravel())
    plant = weather(payload, model)
    return plant.rhs(0, plant.pack(plant.seed[plant.r, :-1], plant.seed[plant.l, :-1]))
