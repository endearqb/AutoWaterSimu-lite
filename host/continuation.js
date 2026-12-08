// A continuation compares the two authored processes before replacing the child's initial state.
import { isDeepStrictEqual } from "node:util";
import { Fault } from "../shared/fault.js";
import { savedPoint } from "./checkpoint.js";
import { udmRuntimeNode } from "./udm.js";

function processFields(model) {
  const fields = new Map(), graph = model.editor;
  fields.set("model_family", model.model_family);
  const { calculationParameters: _settings, authoring_mode: _mode, ...metadata } = graph.metadata ?? {};
  fields.set("metadata", metadata);
  for (const n of graph.nodes) {
    const { label: _label, ...data } = n.data;
    fields.set("node." + n.id, { type: n.type, ...(n.volume_mode === "variable" && {volume_mode: n.volume_mode}),
      data: n.type === "input" ? {volume: data.volume} : data });
    if (n.type === "udm") {
      const { udm_model_id: _id, udm_model_version: _version, udm_model_snapshot: snapshot, ...reaction } = udmRuntimeNode(model, n.id);
      fields.set("node." + n.id + ".reaction", { ...reaction, components: snapshot.components });
    }
  }
  for (const e of graph.edges) {
    const { label: _label, ...data } = e.data;
    if (data.flow_rule === "inlet") delete data.flow_rate;
    fields.set("edge." + e.id, {source: e.source, target: e.target, data});
  }
  return fields;
}

function changedFields(left, right, prefix, differences) {
  if (differences.length >= 12 || isDeepStrictEqual(left, right)) return;
  if (left && right && typeof left === "object" && typeof right === "object" && Array.isArray(left) === Array.isArray(right)) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
      changedFields(left[key], right[key], prefix+"."+key, differences);
  } else differences.push(prefix);
}

export function continuationPoint(source, modelId, index) {
  if (source.record.model_id !== modelId || source.model.project_id !== modelId ||
      source.job.request_id !== source.record.run_id || source.model.revision !== source.record.source_revision)
    throw new Fault("INVALID_PARENT", 422, "父运行与当前项目或冻结身份不符");
  const point = savedPoint(source, index === undefined ? source.series.timestamps.length - 1 : index);
  return { ...point, seed: {...point.seed, result_sha256:source.record.result_sha256} };
}

export function applyContinuation(payload, model, source, index) {
  const point = continuationPoint(source, model.project_id, index);
  const from = processFields(source.model), to = processFields(model);
  const changed = [];
  for (const key of new Set([...from.keys(), ...to.keys()])) changedFields(from.get(key),to.get(key),key,changed);
  if (changed.length) throw new Fault("PARENT_MODEL_CHANGED", 422, "父子工艺输入不同 · " + changed.slice(0,12).join("、"));
  const byId = new Map(point.nodes.map(n => [n.id,n]));
  for (const n of payload.nodes.filter(n => !n.is_inlet && !n.is_outlet)) {
    const parent = byId.get(n.node_id);
    n.initial_volume = parent.volume;
    n.initial_concentrations = Object.fromEntries(payload.component_schema.components.map(k => [k,parent.concentrations[k]]));
  }
  return point;
}
