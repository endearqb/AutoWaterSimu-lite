"""历史案例的适配层。仅当输入选择具体模型时才加载相应公式。"""
import numpy as np
from .core import Model as GenericModel, _names


class Model(GenericModel):
    job_types = GenericModel.job_types | {"simulation.asm1.v1"}
    families = GenericModel.families | {"asm1"}
    node_fields = {**GenericModel.node_fields, "asm1": {"asm1_parameters"}, "settler_layer": set()}
    extra_fields = {"transfer_edges", "settlers"}

    def configure_extensions(self, payload):
        nodes = payload["nodes"]
        transfer = payload.get("transfer_edges", [])
        if transfer:
            _names([e["edge_id"] for e in [*payload["edges"], *transfer]], "边 ID")
        self.asm_rows = np.flatnonzero(np.array(self.node_types) == "asm1")
        if len(self.asm_rows):
            from . import asm1
            self.asm_cols = [self.names.index(k) for k in asm1.COMPONENTS]
            self.asm_ix = np.ix_(self.asm_rows, self.asm_cols)
            self.params = np.array([nodes[i]["asm1_parameters"] for i in self.asm_rows], dtype=np.float64)
            if (self.params.shape != (len(self.asm_rows), 19) or not np.isfinite(self.params).all()
                    or (self.params < 0).any() or (self.params[:, 10:12] <= 0).any()):
                raise ValueError("ASM1 需要 19 个有限非负参数且产率为正")
            def apply_reaction(c, dc, volume=None):
                dc[self.asm_ix] += asm1.reaction(c[self.asm_ix], self.params)
                dc[self.asm_rows, self.asm_cols[5]] = 0

            self.reactions.append(apply_reaction)
        specs = payload.get("settlers", [])
        if len(specs) > 1 or bool(specs) != bool(transfer) or any(e["law"] != "takacs" for e in transfer):
            raise ValueError("传质仅支持一座二沉池的完整 Takács 层间边")
        self.settler = None
        if (specs or len(self.asm_rows)) and payload["component_schema"]["unit"] != "mg/L":
            raise ValueError("现有专用模型参数要求 mg/L")
        if specs:
            from .settler import Settler
            self.settler = Settler(specs[0], transfer, self)
            if self.delay.rows.size:
                self.flow_transfers.append(self.settler.apply)
            else:
                self.transfers.append(self.settler.apply)
