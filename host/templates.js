import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { Fault } from "../shared/document.js";

// The menu and the model tools resolve the same packaged documents.
export const templates = [
  { id: "udm_bsm1_example", name: "UDM开环BSM1项目", capability: "preflight" },
  { id: "mixed_tank", name: "三节点物料衡算", capability: "preflight" },
  { id: "udm_blank", name: "空白 UDM 项目", capability: "requires_binding" },
];
const files = new Map([
  ["udm_bsm1_example", "../examples/UDM开环BSM1项目.json"],
  ["bsm1_open_flow", "../lib/bsm1-flow.json"],
  ["asm1_clarifier", "../shared/clarifier.json"],
  ["udm_single", "../shared/udm-example.json"],
  ["udm_series", "../shared/udm-series.json"],
  ["mixed_tank", "../sample.canvas.json"],
]);

export function templateDocument(id) {
  if (id === "udm_blank") return {
    schema_version: "canvas_graph.v1", graph_id: "graph_" + randomUUID(), name: "空白 UDM 项目",
    exported_at: new Date().toISOString(), nodes: [], edges: [],
    metadata: { authoring_mode: "blank", component_schema: { components: [], unit: "mg/L" } },
  };
  const file = files.get(id);
  if (!file) throw new Fault("UNKNOWN_TEMPLATE", 422, "请从当前工作台的模板目录选择");
  const graph = JSON.parse(fs.readFileSync(new URL(file, import.meta.url), "utf8"));
  if (id === "bsm1_open_flow") graph.exported_at = new Date().toISOString();
  if (id === "mixed_tank") {
    graph.name = "三节点物料衡算";
    graph.metadata = { ...graph.metadata, component_schema: { components: ["COD"], unit: "mg/L" } };
  }
  return graph;
}
