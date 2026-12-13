import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { Fault } from "../shared/document.js";
import { exampleTemplates } from "../shared/example-templates.js";

// The menu and the model tools resolve the same packaged documents.
export const templates = [
  ...exampleTemplates,
  { id: "udm_blank", name: "空白 UDM 项目", capability: "requires_binding" },
];
const files = new Map([
  ["udm_bsm1_example", "../examples/UDM开环BSM1项目.json"],
  ["clarifier_1d", "../skills/aw-clarifier-setup/assets/clarifier-1d.json"],
  ["clarifier_3x3", "../skills/aw-clarifier-setup/assets/clarifier-3x3.json"],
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
  if (id === "clarifier_1d" || id === "clarifier_3x3") {
    graph.editor.name = exampleTemplates.find(t => t.id === id).name;
    graph.editor.exported_at = new Date().toISOString();
    graph.editor.metadata.template_source = id;
  }
  if (id === "bsm1_open_flow") graph.exported_at = new Date().toISOString();
  if (id === "mixed_tank") {
    graph.name = exampleTemplates.find(t => t.id === id).name;
    graph.metadata = { ...graph.metadata, component_schema: { components: ["COD"], unit: "mg/L" } };
  }
  return graph;
}
