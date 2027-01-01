import { intensive, isIntensive, solverUnit, temperatureOffset, lowerLimit, freezeClasses } from "../shared/intensive.js";
import { compileHydraulics, usesFlowRules } from "../shared/hydraulics.js";
import {compileTransfers} from "./transfers.js";
import {
  Fault,
  componentUnit,
  componentMeasures,
  inventoryProject,
  componentFields,
  missingInitials,
  fieldPlace,
  components,
  object,
  ownValue,
  validateGraph,
  computeRevision,
} from "../shared/document.js";
import { udmRuntimeNode } from "./udm.js";
import { basisAliases, basisKey, customMeasure, isConcentrationUnit, projectConcentration } from "../shared/udm-units.js";
import { defaults, defaultSettings, durationLimit, graphLimits, maxSavedValues, methods, outputValues } from "../shared/solver-settings.js";
import validators from "../lib/contracts.cjs";
const { validateContract } = validators;

export const jobType = "simulation.material_balance.v1";
function requireInput(ok, field) {
  if (!ok) throw new Fault("INVALID_INPUT", 422, field);
}
export function checkOutputBudget(parameters, nodes, components, edges, transfers) {
  const intervals = parameters.hours * parameters.steps_per_hour;
  requireInput(Number.isSafeInteger(intervals) && intervals >= 1, "时间网格应为正整数个等距间隔");
  const points = intervals + 1;
  const values = outputValues(nodes.length, components.length, edges.length, transfers, points);
  requireInput(values <= maxSavedValues, `保存数值 ${values} 超出预算 ${maxSavedValues}，请降低采样频率或缩短时长`);
  return values;
}
// at = [graph, object_type, entity, field, component] words the error and tells the client where to look.
function numeric(v, field, min = 0, at = null) {
  if (at) {
    const n = typeof v === "number" || (typeof v === "string" && v.trim() !== "") ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= min) return n;
    const { phrase, context } = fieldPlace(...at, v);
    throw new Fault("INVALID_INPUT", 422, phrase + (v == null || v === "" ? "未填写" : Number.isFinite(n) ? "不能小于 " + min + "（当前 " + n + "）" : "「" + String(v).slice(0, 32) + "」不是数字"), context);
  }
  requireInput(
    typeof v === "number" || (typeof v === "string" && v.trim() !== ""),
    field,
  );
  const n = Number(v);
  requireInput(Number.isFinite(n) && n >= min, field);
  return n;
}
function known(obj, keys, field) {
  requireInput(object(obj), field);
  for (const k of Object.keys(obj))
    requireInput(keys.includes(k), field + "." + k);
}
function reachable(ids, edges, source, target) {
  const seen = new Set(ids),
    queue = [...seen],
    next = new Map();
  for (const edge of edges) {
    const neighbors = next.get(edge[source]) ?? [];
    neighbors.push(edge[target]);
    next.set(edge[source], neighbors);
  }
  for (let i = 0; i < queue.length; i++)
    for (const id of next.get(queue[i]) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  return seen;
}
// Source equivalents: runtimeNode, runtimeEdge and buildSimulationInput in standaloneComputeService.ts.
export function compileJob(model, { id, now, owner, seconds }, adapter = {}) {
  const family = adapter.family ?? model.model_family;
  const udm = family === "udm";
  const asm = family === "asm1" && model.editor.metadata?.asm1_variant === "autowatersimu_19";
  const type = asm ? "simulation.asm1.v1" : udm ? "simulation.udm.v1" : jobType;
  if (!asm && !udm && family !== "material_balance")
    throw new Fault("UNSUPPORTED_MODEL", 422, String(family));
  const graph = model.editor,
    meta = graph.metadata ?? {},
    keys = components(graph),
    automatic = new Set();
  validateGraph(graph);
  requireInput(graph.nodes.length <= graphLimits.nodes && graph.edges.length <= graphLimits.edges,
    `当前 ${graph.nodes.length} 个节点、${graph.edges.length} 条边；计算上限为 ${graphLimits.nodes} 个节点、${graphLimits.edges} 条边`);
  const groups = compileTransfers(graph);
  const hydraulic = graph.edges.filter(e => e.data?.kind !== "transfer");
  const internalOnly = !hydraulic.length && graph.nodes.every(n => ["tank", "udm"].includes(n.type));
  const inventoryOnly = internalOnly && inventoryProject(graph);
  const closed = internalOnly && (groups.length > 0 || inventoryOnly);
  const segments = meta.timeSegments === undefined ? [] : meta.timeSegments;
  if (!Array.isArray(segments) || segments.length > 1)
    throw new Fault("UNSUPPORTED_SEGMENTS", 422, "metadata.timeSegments");
  known(
    meta,
    [
      "timeSegments",
      "calculationParameters",
      "component_schema",
      "customParameters", "quantity_kinds",
      "template_source", "authoring_mode", "transfer_groups", "transfer_display", ...(asm ? ["asm1_variant"] : []), ...(adapter.metadataKeys ?? []),
      "legacy",
    ],
    "metadata",
  );
  if (meta.legacy !== undefined)
    known(meta.legacy, ["version"], "metadata.legacy");
  const fields = componentFields(graph), classes=meta.component_schema?.quantity_classes;
  const kind=k=>intensive(meta.component_schema,k);
  if (classes) requireInput(model.schema_version==="aw_project.v2" && !asm && !adapter.reactor,"强度量需要普通物料或 UDM v2 项目");
  let aliases;
  try { aliases = basisAliases(fields, meta.quantity_kinds); } catch (e) { throw new Fault("INVALID_INPUT",422,e.message); }
  const measures = new Map(fields.map(f => [f.key, isIntensive(f) ? null : customMeasure(f.unit, aliases)]));
  for (const f of fields.filter(f => measures.get(f.key))) {
    requireInput(!asm && !adapter.reactor, "固定工艺模板不能更改计量种类");
    const checked = projectConcentration(f,{aliases});
    requireInput(!checked.field, checked.message);
  }
  const density = (key, value, volume) => {
    if (kind(key)) return value+temperatureOffset(kind(key).unit);
    const m = measures.get(key);
    if (!m) return value;
    const converted = value * m.scale / (m.extensive ? volume : 1);
    requireInput(Number.isFinite(converted), key + " 换算后超出数值范围");
    return converted;
  };
  const allowedUnit = adapter.allowedUnit ?? ((key, unit) => kind(key) ? unit===kind(key).unit : customMeasure(unit,aliases) || (udm ? isConcentrationUnit(unit,aliases) : unit === "mg/L"));
  for (const [field, records] of [
    ["components", meta.component_schema?.components],
    ["customParameters", meta.customParameters],
  ]) {
    if (records === undefined) continue;
    requireInput(Array.isArray(records), field);
    const names = new Set();
    for (const item of records) {
      const k = typeof item === "string" ? item : item?.name;
      requireInput(
        typeof k === "string" && keys.includes(k) && !names.has(k),
        field + " 组分名称无效或重复",
      );
      if (object(item)) {
        known(item, ["name", "unit", "label", "description", "basis", "basis_key"], field + "." + k);
        requireInput(
          item.unit === undefined || allowedUnit(k, item.unit),
          field + "." + k + ".unit",
        );
      }
      names.add(k);
    }
  }
  requireInput(
    Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 600,
    "time_limit_sec (1–600)",
  );
  if (meta.authoring_mode === "blank" && !keys.length)
    throw new Fault("MISSING_COMPONENTS", 422, "请先在项目中登记组分与单位");
  requireInput(
    keys.length > 0 && keys.length <= graphLimits.components,
    `当前 ${keys.length} 个项目组分，计算需要 1–${graphLimits.components} 个组分`,
  );
  known(
    meta.component_schema ?? {},
    ["components", "unit", "component_schema_id","quantity_classes"],
    "component_schema",
  );
  for (const k of keys)
    requireInput(
      allowedUnit(k, componentUnit(graph, k)) &&
        !["volume", "label", "source", "target", "flow_rate"].includes(k),
      k + " 计量单位",
    );
  const missing = missingInitials(graph);
  if (meta.authoring_mode === "blank" || missing.length) {
    const absent = v => v == null || v === "";
    const volumes = graph.nodes.filter(n=>!inventoryOnly && ["tank","udm","asm1"].includes(n.type) && absent(n.data.volume)).map(n=>n.id);
    const flows = hydraulic.filter(e=>e.data?.flow_rule!=="balance" && absent(e.data?.flow_rate) &&
      !(e.data?.flow_rule==="inlet" && graph.nodes.some(n=>n.id===e.source && n.forcing))).map(e=>e.id);
    const unbound = graph.nodes.filter(n=>n.type==="udm" && !adapter.reactor && !model.udm_workspace?.bindings?.[n.id]).map(n=>n.id);
    const count = missing.reduce((n,row)=>n+row.components.length,0);
    const parts = [count && `${missing.length} 个节点缺 ${count} 项初值`,volumes.length && `缺少容积 ${volumes.join("、")}`,
      flows.length && `缺少流量 ${flows.join("、")}`,unbound.length && `尚未绑定模型 ${unbound.join("、")}`].filter(Boolean);
    if (parts.length) throw new Fault(count ? "MISSING_INITIAL" : unbound.length ? "INVALID_UDM" : "INVALID_INPUT",422,
      (count ? missing[0].node+".initial."+missing[0].components[0]+" 尚未填写 · " : "")+parts.join("；"),
      {missing,count,volumes,flows,unbound});
  }
  const config =
    meta.calculationParameters === undefined ? {} : meta.calculationParameters;
  known(config, [...Object.keys(defaults), "max_step_h"], "calculationParameters");
  const preset = adapter.defaults ?? defaultSettings(family);
  const parameters = { ...preset, ...config };
  for (const k of Object.keys(defaults))
    if (!Object.hasOwn(config, k)) automatic.add(k + "=" + preset[k]);
  for (const k of ["hours", "steps_per_hour", "tolerance"])
    parameters[k] = numeric(parameters[k], k);
  requireInput(
    parameters.hours > 0 &&
      parameters.hours <= durationLimit(family) &&
      Number.isSafeInteger(parameters.steps_per_hour) &&
      parameters.steps_per_hour >= 1 &&
      parameters.tolerance > 0 &&
      parameters.tolerance <= 0.01,
    "hours / steps_per_hour / tolerance",
  );
  requireInput(
    methods.includes(parameters.solver_method) && (!adapter.defaults || ["scipy_solver", "bdf_sparse"].includes(parameters.solver_method)),
    "无效的积分方法",
  );
  if (parameters.max_step_h !== undefined) {
    parameters.max_step_h = numeric(parameters.max_step_h, "max_step_h");
    requireInput(parameters.max_step_h > 0, "内部最大步长须大于零");
  }
  checkOutputBudget(parameters, graph.nodes, keys, hydraulic, groups);
  if (segments.length) {
    const s = segments[0];
    if (
      !object(s) ||
      Object.keys(s).some(
        (k) => !["id", "startHour", "endHour", "edgeOverrides"].includes(k),
      ) ||
      s.startHour !== 0 ||
      s.endHour !== parameters.hours ||
      (s.edgeOverrides !== undefined &&
        (!object(s.edgeOverrides) || Object.keys(s.edgeOverrides).length))
    )
      throw new Fault(
        "UNSUPPORTED_SEGMENTS",
        422,
        "仅支持覆盖全时长且无参数切换的单段",
      );
  }
  const flowProgram = usesFlowRules(graph) ? compileHydraulics(graph,{hours:parameters.hours}) : null;
  if (flowProgram && (asm || adapter.reactor)) throw new Fault("UNSUPPORTED_MODEL",422,"通用进水与流量规则需要 UDM 或物料衡算项目");
  const initialFlows=new Map(flowProgram?.report.flows.map(e=>[e.id,e.first]));
  const internalTypes = ["tank", ...(udm ? ["udm"] : []), ...(asm ? ["asm1"] : [])];
  const hydraulics = flowProgram && structuredClone(flowProgram.hydraulics);
  for (const inlet of hydraulics?.inlets ?? []) {
    const s = inlet.forcing;
    if (!s) continue;
    const volume = Number(graph.nodes.find(n => n.id === inlet.node_id).data.volume ?? 1);
    s.units = s.columns.map((k,i) => kind(k) ? solverUnit(kind(k)) : measures.get(k)?.solverUnit ?? s.units[i]);
    s.values = s.values.map(row => row.map((v,i) => density(s.columns[i],v,volume)));
  }
  const nodes = graph.nodes.map((n) => {
    if (!["input", "output", ...internalTypes].includes(n.type))
      throw new Fault("UNSUPPORTED_MODEL", 422, n.id + "." + n.type);
    known(n.data, ["label", "volume", ...keys, ...(asm && n.type === "asm1" ? ["asm1_parameters"] : [])], n.id);
    if (n.type === "asm1")
      requireInput(Array.isArray(n.data.asm1_parameters) && n.data.asm1_parameters.length === 19 &&
        n.data.asm1_parameters.every(v => Number.isFinite(v) && v >= 0) &&
        n.data.asm1_parameters.slice(10,12).every(v => v > 0), n.id + " ASM1 参数无效");
    const initial_concentrations = Object.fromEntries(
      keys.map((k) => [k, n.forcing ? n.forcing.values[n.forcing.window?.start_index ?? 0][n.forcing.columns.indexOf(k)] : numeric(ownValue(n.data, k), n.id + "." + k, kind(k) ? lowerLimit(kind(k)) : 0, [graph, "node", n, "concentration", k])]),
    );
    let volume = n.data.volume;
    if (inventoryOnly && volume == null) {
      volume = 1;
      automatic.add("总量模型参考容积 1 m³");
    }
    if (volume === undefined && !internalTypes.includes(n.type)) {
      volume = 1;
      automatic.add("边界节点占位容积 1 m³");
    }
    const initial_volume = numeric(volume, n.id + ".volume", 0, [graph, "node", n, "volume"]);
    requireInput(initial_volume > 0, n.id + ".volume > 0");
    return {
      node_id: n.id,
      node_type: n.type,
      ...(n.type === "udm" ? (adapter.reactor ?? udmRuntimeNode)(model, n.id) : {}),
      ...(n.type === "asm1" ? {asm1_parameters:n.data.asm1_parameters} : {}),
      initial_volume,
      ...(n.volume_mode === "variable" ? { volume_mode: "variable" } : {}),
      initial_concentrations:Object.fromEntries(Object.entries(initial_concentrations).map(([k,v]) => [k,density(k,v,initial_volume)])),
      is_inlet: n.type === "input",
      is_outlet: n.type === "output",
    };
  });
  requireInput(nodes.some(n => internalTypes.includes(n.node_type)), "缺少内部池");
  const storage = new Set(nodes.filter(n => n.volume_mode === "variable").map(n => n.node_id));
  for (const type of [...(closed || storage.size ? [] : ["input", "output"]), ...(asm ? ["asm1"] : [])])
    requireInput(nodes.some(n => n.node_type === type), "缺少 " + type);
  const edges = hydraulic.map((e) => {
    const data = e.data ?? {};
    known(data, ["flow_rate", "concentration_transform", "label", "kind", "flow_rule"], e.id);
    const flow_rate = initialFlows.get(e.id) ?? numeric(data.flow_rate, e.id + ".flow_rate", 0, [graph, "edge", e, "flow_rate"]),
      transforms =
        data.concentration_transform === undefined
          ? {}
          : data.concentration_transform;
    known(transforms, keys, e.id + ".concentration_transform");
    const concentration_transform = Object.fromEntries(
      keys.map((k) => {
        const raw = ownValue(transforms, k),
          pair = raw === undefined ? {} : raw;
        known(pair, ["a", "b"], e.id + "." + k);
        for (const key of ["a", "b"])
          if (!Object.hasOwn(pair, key))
            automatic.add("缺省边变换 " + key + "=" + (key === "a" ? 1 : 0));
        return [
          k,
          Object.fromEntries(
            ["a", "b"].map((key) => [
              key,
              numeric(
                Object.hasOwn(pair, key) ? pair[key] : key === "a" ? 1 : 0,
                e.id + "." + k + "." + key,
                -Infinity,
              ) * (key === "b" ? (measures.get(k)?.scale ?? 1) : 1),
            ]),
          ),
        ];
      }),
    );
    if (udm && !flowProgram && !storage.has(e.source) && !storage.has(e.target))
      requireInput(flow_rate > 0, e.id + " 需要正流量");
    return {
      edge_id: e.id,
      source_node_id: e.source,
      target_node_id: e.target,
      flow_rate,
      concentration_transform,
    };
  });
  if (udm && !adapter.reactor) {
    const bases = new Map();
    for (const node of nodes.filter(n => n.node_type === "udm")) {
      for (const { local_var, canonical_var } of node.udm_variable_bindings) {
        requireInput(!kind(canonical_var),node.node_id+" · "+canonical_var+" 为强度量，不能绑定物料反应");
        const basis = measures.get(canonical_var)?.kind.key ?? basisKey(node.udm_model_snapshot.components.find(c => c.name === local_var)?.basis, aliases);
        requireInput(basis && (!bases.has(canonical_var) || bases.get(canonical_var) === basis),
          node.node_id + "." + canonical_var + " 反应池的计量基准不一致");
        bases.set(canonical_var, basis);
      }
    }
  }
  const downstream = reachable(
    [...nodes.filter((n) => n.is_inlet).map((n) => n.node_id), ...storage],
    edges,
    "source_node_id",
    "target_node_id",
  );
  const upstream = reachable(
    [...nodes.filter((n) => n.is_outlet).map((n) => n.node_id), ...storage],
    edges,
    "target_node_id",
    "source_node_id",
  );
  const reservoirIds = new Set(groups.filter(g => g.boundary_exchange === "fixed_reservoir")
    .flatMap(g => g.edges.flatMap(e => [e.source_node_id,e.target_node_id])));
  for (const n of nodes) {
    const incoming = edges.filter((e) => e.target_node_id === n.node_id),
      outgoing = edges.filter((e) => e.source_node_id === n.node_id);
    requireInput(
      (closed || ((n.is_inlet || n.is_outlet) && reservoirIds.has(n.node_id) && !incoming.length && !outgoing.length) ||
        (downstream.has(n.node_id) && upstream.has(n.node_id) && (incoming.length || outgoing.length))) &&
        (!n.is_inlet || !incoming.length) &&
        (!n.is_outlet || !outgoing.length),
      n.node_id + " 连通性或方向",
    );
    if (internalTypes.includes(n.node_type) && n.volume_mode !== "variable") {
      const sum = (list) => list.reduce((s, e) => s + e.flow_rate, 0),
        qi = sum(incoming),
        qo = sum(outgoing);
      requireInput(
        Math.abs(qi - qo) <= 1e-9 * Math.max(1, qi, qo),
        n.node_id + " 进出流量不平衡",
      );
    }
  }
  const job = {
    schema_version: "compute_job.v1",
    job_id: "job_" + id,
    job_type: type,
    queue: "simulation",
    request_id: id,
    idempotency_key: id,
    payload: {
      schema_version: classes ? "simulation_input.v2" : "simulation_input.v1",
      simulation_input_id: "si_" + id,
      process_graph_id: graph.graph_id,
      process_graph_version: computeRevision(model),
      job_type: type,
      component_schema: {
        component_schema_id:
          meta.component_schema?.component_schema_id ??
          (adapter.schemaId ?? "material_balance_components.v1"),
        components: keys,
        ...(inventoryOnly && {inventory_only:true}),
        unit: meta.quantity_kinds?.length ? (measures.get(keys[0])?.solverUnit ?? componentUnit(graph,keys[0])) : "mg/L",
        ...(classes ? {
          quantity_classes:freezeClasses(classes),
          units:Object.fromEntries(keys.map(k=>[k,kind(k) ? solverUnit(kind(k)) : measures.get(k)?.solverUnit ?? componentUnit(graph,k)])),
          authored_units:Object.fromEntries(keys.map(k=>[k,componentUnit(graph,k)])),
          flux_units:Object.fromEntries(keys.filter(k=>!kind(k)).map(k=>[k,componentMeasures(graph,k).flux])),
          ...(meta.quantity_kinds?.length && {quantity_kinds:structuredClone(meta.quantity_kinds)}),
        } : meta.quantity_kinds?.length ? {quantity_kinds:structuredClone(meta.quantity_kinds),
          units:Object.fromEntries(keys.map(k => [k,measures.get(k)?.solverUnit ?? componentUnit(graph,k)])),
          flux_units:Object.fromEntries(keys.map(k => [k,componentMeasures(graph,k).flux])),
          authored_units:Object.fromEntries(keys.map(k => [k,componentUnit(graph,k)]))} : adapter.units ? {units:adapter.units} :
          udm && keys.some(k => componentUnit(graph,k) !== "mg/L") ? {units:Object.fromEntries(keys.map(k => [k,componentUnit(graph,k)]))} : {}),
      },
      nodes,
      edges,
      parameters,
      ...(groups.length ? {formula_transfers:groups} : {}),
      ...(hydraulics ? {hydraulics} : {}),
      runtime_options: asm ? {model_family:"asm1"} : udm ? { model_family: "udm" } : {},
    },
    context: {
      source_system: "autowatersimu",
      requested_by: owner,
      trace_id: id,
    },
    execution: {
      time_limit_sec: seconds,
      priority: "normal",
      required_capabilities: [model.model_family, "ode"],
    },
    created_at: now,
  };
  try {
    validateContract("simulation_input", job.payload);
    validateContract("compute_job", job);
  } catch (e) {
    throw new Fault("INVALID_INPUT", 422, e.message);
  }
  return { job, defaults: [...automatic] };
}
