// A continuation compares the two authored processes before replacing the child's initial state.
import { isDeepStrictEqual } from "node:util";
import { Fault } from "../shared/fault.js";
import { intensive, withinSolverRange } from "../shared/intensive.js";
import { savedPoint } from "./checkpoint.js";
import { frozenBasis, frozenUnit } from "./frozen-units.js";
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

// Integration leaves round-off below zero that the parent's saved-point check accepts (core.check_saved_state:
// down to -max(10·tol, 1e-9)); a run starts only from non-negative values, so those tails start the child at
// zero and the review lists them. A value below that floor cannot come from a verified parent.
function seedValue(v, floor, node_id, component, roundoff, schema) {
  const field=intensive(schema,component);
  if (field && !withinSolverRange(field,v))
    throw new Fault("INVALID_PARENT",422,node_id+" / "+component+" 的父值超出子模型声明范围（"+field.unit+"）");
  if (!(v < 0)) return v;
  if (v < floor) throw new Fault("INVALID_PARENT", 422, "父保存点 " + node_id + " / " + component + " = " + v + "，低于保存点下限 " + floor);
  roundoff.count++;
  if (v < roundoff.min) roundoff.min = v;
  if (roundoff.items.length < 12) roundoff.items.push({node_id, component, value:v});
  return 0;
}

export function continuationPoint(source, modelId, index) {
  if (source.record.model_id !== modelId || source.model.project_id !== modelId ||
      source.job.request_id !== source.record.run_id || source.model.revision !== source.record.source_revision)
    throw new Fault("INVALID_PARENT", 422, "父运行与当前项目或冻结身份不符");
  const point = savedPoint(source, index === undefined ? source.series.timestamps.length - 1 : index);
  return { ...point, seed: {...point.seed, result_sha256:source.record.result_sha256} };
}

export function applyContinuation(payload, model, source, index, { mode = "continue" } = {}) {
  if (!["continue", "seed"].includes(mode)) throw new Fault("INVALID_PARENT", 422, "parent_mode 取 continue 或 seed");
  if (mode === "seed") return seedState(payload, model, source, index);
  const point = continuationPoint(source, model.project_id, index);
  const from = processFields(source.model), to = processFields(model);
  const changed = [];
  for (const key of new Set([...from.keys(), ...to.keys()])) changedFields(from.get(key),to.get(key),key,changed);
  if (changed.length) throw new Fault("PARENT_MODEL_CHANGED", 422, "父子工艺输入不同 · " + changed.slice(0,12).join("、"));
  const byId = new Map(point.nodes.map(n => [n.id,n])), floor = savedFloor(source), roundoff = tally();
  for (const n of payload.nodes.filter(n => !n.is_inlet && !n.is_outlet)) {
    const parent = byId.get(n.node_id);
    n.initial_volume = parent.volume;
    n.initial_concentrations = Object.fromEntries(payload.component_schema.components.map(k =>
      [k,seedValue(parent.concentrations[k],floor,n.node_id,k,roundoff,payload.component_schema)]));
  }
  point.summary = {mode, ...(roundoff.count && {roundoff})};
  return point;
}

const tally = () => ({count:0, min:0, items:[]});
function savedFloor(source) {
  const tol = source.job.payload.parameters?.tolerance;
  return -Math.max(10*(Number.isFinite(tol) ? tol : 0), 1e-9);
}

function seedState(payload, model, source, index) {
  const point = continuationPoint(source, model.project_id, index);
  const parentPayload = source.job.payload, byId = new Map(point.nodes.map(n => [n.id,n]));
  const child = {model,job:{payload}};
  const shared = payload.component_schema.components.filter(k => {
    if (!point.components.includes(k) || frozenUnit(parentPayload,k) !== frozenUnit(payload,k)) return false;
    const a=intensive(parentPayload.component_schema,k), b=intensive(payload.component_schema,k);
    if (a || b) return a?.quantity===b?.quantity;
    const before = frozenBasis(source,k), after = frozenBasis(child,k);
    // Ordinary material balances and ASM1 can have implicit bases. UDM requires an unambiguous
    // match across the project fields and frozen reactor bindings, just like a frame comparison.
    if (before === undefined && after === undefined)
      return model.model_family !== "udm" && source.model.model_family === model.model_family;
    return !!before && before === after;
  });
  const floor = savedFloor(source), roundoff = tally(), seeded = [], keptNodes = [];
  for (const n of payload.nodes.filter(n => !n.is_inlet && !n.is_outlet)) {
    const parent = byId.get(n.node_id);
    const from = parentPayload.nodes.find(x => x.node_id === n.node_id);
    if (!parent || from.is_inlet || from.is_outlet) { keptNodes.push(n.node_id); continue; }
    if (n.volume_mode === "variable") n.initial_volume = parent.volume;
    for (const k of shared) n.initial_concentrations[k] = seedValue(parent.concentrations[k],floor,n.node_id,k,roundoff,payload.component_schema);
    seeded.push(n.node_id);
  }
  if (!seeded.length || !shared.length)
    throw new Fault("INVALID_PARENT", 422, "播种需要同 ID 的内部节点，且至少一个同名组分的单位和计量基准一致");
  const keptComponents = payload.component_schema.components.filter(k => !shared.includes(k));
  point.summary = {mode:"seed", seeded_nodes:seeded.length,
    ...(keptNodes.length && {kept_nodes:keptNodes}), ...(keptComponents.length && {kept_components:keptComponents}),
    ...(roundoff.count && {roundoff})};
  return point;
}
