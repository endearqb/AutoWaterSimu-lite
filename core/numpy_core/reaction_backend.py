"""Build the NumPy reactions for each bound pool."""
from .udm import NodeReaction


def build_reactions(nodes, names, backend=None):
    if backend not in (None, "python"):
        raise ValueError(f"未知的 NumPy 反应后端 {backend}")
    pools = [NodeReaction(row, node, names) for row, node in nodes]
    return pools, [pool.apply for pool in pools]
