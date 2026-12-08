"""NumPy/SciPy 版物料衡算的公开入口。"""
from .core import Model as GenericModel, Result, integrate


def __getattr__(name):
    if name == "Model":
        from .adapters import Model
        return Model
    raise AttributeError(name)

__all__ = ["GenericModel", "Model", "Result", "integrate"]
