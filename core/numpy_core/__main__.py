"""用法：从 core/ 执行 python -m numpy_core cases/asm1.json output.npz。"""
import argparse
import json
from pathlib import Path

import numpy as np
from . import GenericModel

parser = argparse.ArgumentParser(description="运行独立的 NumPy/SciPy 物料衡算")
parser.add_argument("input", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
if args.output.suffix != ".npz":
    parser.error("输出路径应以 .npz 结尾")
job = json.loads(args.input.read_text())
payload = job.get("payload", job)
if payload.get("formula_transfers") and not (payload.get("settlers") or payload.get("transfer_edges") or
                                            any(n["node_type"] == "asm1" for n in payload["nodes"])):
    model = GenericModel(payload)
else:
    from . import Model
    model = Model(payload)
result = model.solve()
np.savez_compressed(args.output, times_h=result.times, state=result.state,
                    nodes=model.node_ids, columns=[*model.names, "volume_m3"])
print(f"{args.output}：{len(result.times)} 个时刻，{len(model.node_ids)} 个节点，{result.nfev} 次求导")
