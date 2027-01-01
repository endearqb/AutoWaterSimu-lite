// Material-flow graph of one component in a frozen run: every flow, every UDM process term and
// every inventory change, at one saved point (rates) or over a window of saved points (amounts).
// The layout belongs to the client; this module only reports roles, quantities and closure.
import {Fault} from "./projects.js";
import {concentrationUnit, edgePoint, frozenMeasure, pointer, tolerance} from "./result-metrics.js";
import {reactionWorker} from "./result-engineering.js";
import {molarConcentration} from "../shared/udm-units.js";
import {uuid} from "./run-files.js";
import {basisAliases, concentrationNumerator, quantity} from "../shared/udm-units.js";
import {compositeShapeError, compositesOf, planComposite} from "../shared/composites.js";
import { materialSelection } from "./frozen-units.js";
import {componentFields, zonesOf} from "../shared/document.js";
import {fate, fateRows, mergeRows, minorShare} from "../shared/sankey-fate.js";
import {isBsm1} from "./bsm1.js";

export const sankeyKeys = ["run_id", "component", "composite", "index", "from_index", "from_h"];
// Node × saved-point evaluations handed to the worker in one query.
export const reactionEvaluationLimit = 200000;

const corrupt = detail => { throw new Fault("ARTIFACT_INVALID", 422, detail); };
const read = (row, i, what) => {
  const v = row?.[i];
  if (!Number.isFinite(v)) corrupt("保存结果缺少有限数值：" + what);
  return v;
};

export async function sankeyPoint(runs, entry, q, projects = runs.projects) {
  if (q?.from_h !== undefined) q = {...q, from_index:startIndex(runs, entry, q)};
  return q?.composite === undefined ? componentSankey(runs, entry, q, projects) : compositeSankey(runs, entry, q, projects);
}

/**
 * A window that starts at a time rather than a saved point, such as the time bar's window: the
 * first saved point at or after from_h, so the amounts cover only saved points inside it.
 */
function startIndex(runs, entry, {run_id, index, from_index, from_h}) {
  if (from_index !== undefined || typeof from_h !== "number" || !Number.isFinite(from_h) ||
      typeof run_id !== "string" || !uuid.test(run_id) || !Number.isSafeInteger(index) || index < 0)
    throw new Fault("INVALID_QUERY", 422, "from_h 须为有限时刻，且不能与 from_index 同时给出");
  const t = runs.result(entry, run_id).series.timestamps;
  if (index >= t.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  const eps = 1e-9 * Math.max(1, Math.abs(t[t.length - 1]));
  const first = t.findIndex(x => x >= from_h - eps);
  if (first < 0 || first >= index) throw new Fault("INVALID_QUERY", 422, "时间窗起点须早于当前保存点");
  return first;
}

async function componentSankey(runs, entry, {run_id, component, index, from_index}, projects, reactions) {
  if (typeof run_id !== "string" || !uuid.test(run_id) || !Number.isSafeInteger(index) || index < 0 ||
      (from_index !== undefined && (!Number.isSafeInteger(from_index) || from_index < 0 || from_index >= index)))
    throw new Fault("INVALID_QUERY", 422, "请选择运行、有效的保存点，以及早于该点的起点");
  const data = runs.result(entry, run_id);
  const {series, job, model, artifact, record} = data, payload = job.payload, t = series.timestamps;
  if (index >= t.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  const components = materialSelection(payload,component);
  const key = component === undefined ? components[0] : component;
  if (!components.includes(key)) throw new Fault("INVALID_QUERY", 422, "冻结输入中没有该组分");
  const unit = concentrationUnit(payload, key);
  const native = frozenMeasure(payload, key), factor = native?.reportFactor ?? 1;
  const amountUnit = native?.display ?? (molarConcentration(unit) ? "mol" : "g");
  const window = from_index !== undefined;
  const first = window ? from_index : index;
  const points = Array.from({length:index - first + 1}, (_, k) => first + k);
  // Window amounts use the trapezoid rule on the saved grid, as the existing mass ledger does.
  const total = values => {
    if (!window) return values[0];
    let s = 0;
    for (let k = 1; k < values.length; k++) s += (t[points[k]] - t[points[k - 1]]) * (values[k] + values[k - 1]) / 2;
    if (!Number.isFinite(s)) corrupt("非有限通量积分");
    return s;
  };

  const labels = new Map(model.editor.nodes.map(n => [n.id, n.data?.label || n.id]));
  const internal = payload.nodes.filter(n => !n.is_inlet && !n.is_outlet);
  const flows = [];
  for (const e of payload.edges) {
    const values = points.map(i => {
      if (!Array.isArray(series.edge_data?.[e.edge_id]?.flow_rate) || !Array.isArray(series.node_data?.[e.source_node_id]?.[key]))
        corrupt("保存结果缺少水力边 " + e.edge_id);
      read(series.edge_data[e.edge_id].flow_rate, i, e.edge_id);
      read(series.node_data[e.source_node_id][key], i, e.source_node_id + "/" + key);
      return edgePoint(data, {component:key}, e, i).flux / factor;
    });
    flows.push({id:e.edge_id, from:e.source_node_id, to:e.target_node_id, kind:"hydraulic", value:total(values),
      path:"/edge_data/" + pointer(e.edge_id) + "/flow_rate"});
  }
  for (const g of payload.formula_transfers ?? []) {
    if (!Object.hasOwn(g.flux_g_h ?? {}, key)) continue;
    for (const e of g.edges) {
      const row = series.transfer_data?.[e.edge_id]?.[key];
      if (!Array.isArray(row)) corrupt("保存结果缺少传质边 " + e.edge_id);
      flows.push({id:e.edge_id, from:e.source_node_id, to:e.target_node_id, kind:g.boundary_exchange ? "boundary" : "transfer",
        group:g.group_id, value:total(points.map(i => read(row, i, e.edge_id) / factor)),
        path:"/transfer_data/" + pointer(e.edge_id) + "/" + pointer(key)});
    }
  }

  const inventory = (id, i) => {
    const v = series.node_data?.[id];
    return read(v?.[key], i, id + "/" + key) * read(v?.volume, i, id + "/volume") / factor;
  };
  // A point reports dM/dt from the neighbouring saved points; a window reports M(end) − M(start).
  const before = Math.max(index - 1, 0), after = Math.min(index + 1, t.length - 1);
  const span = t[after] - t[before];
  const storage = id => window ? inventory(id, index) - inventory(id, first)
    : span > 0 ? (inventory(id, after) - inventory(id, before)) / span : null;

  const udm = internal.filter(n => n.node_type === "udm" && (n.udm_processes ?? []).length);
  const nodes = payload.nodes.map(n => ({id:n.node_id, label:labels.get(n.node_id) ?? n.node_id, type:n.node_type,
    role:n.is_inlet ? "inlet" : n.is_outlet ? "outlet" : "internal"}));
  const byId = new Map(nodes.map(n => [n.id, n]));
  for (const n of internal) {
    const row = byId.get(n.node_id);
    row.inventory = inventory(n.node_id, index);
    if (window) row.initial = inventory(n.node_id, first);
    row.storage = storage(n.node_id);
    row.reaction = {source:"none", total:0, processes:[]};
  }

  let source = udm.length ? "recomputed" : "none", note;
  const fixed = n => {
    const local = (n.udm_variable_bindings ?? []).find(b => b.canonical_var === key)?.local_var ?? key;
    return (n.udm_model_snapshot?.components ?? []).some(c => c.name === local && ["true","1","yes","on"].includes(String(c.is_fixed ?? c.isFixed ?? false).toLowerCase()));
  };
  const solved = udm.filter(n => !fixed(n));
  if (solved.length) {
    try {
      if (record.engine !== "numpy") throw new Fault("REACTION_UNAVAILABLE", 422, "当前运行的引擎不支持按过程复算反应项");
      if (udm.length * points.length > reactionEvaluationLimit)
        throw new Fault("REACTION_UNAVAILABLE", 422, "时间窗内保存点过多，无法逐点复算反应分项");
      const terms = await (reactions ?? processTerms)(projects, data, udm, points, [key]);
      solved.forEach(n => {
        const {volumes, rows} = terms.get(n.node_id);
        const processes = n.udm_processes.map((p, k) => ({index:k, name:String(p.name || "过程 " + (k + 1)),
          value:total(rows.map((r, m) => r[k][terms.column(key)] * volumes[m] / factor))}));
        byId.get(n.node_id).reaction = {source:"recomputed", total:processes.reduce((s, p) => s + p.value, 0), processes};
      });
    } catch (err) {
      if (!(err instanceof Fault) || err.code === "ARTIFACT_INVALID") throw err;
      source = "balance";
      note = err.message;
    }
  }
  const net = id => flows.reduce((s, f) => s + (f.to === id ? f.value : 0) - (f.from === id ? f.value : 0), 0);
  for (const n of udm) {
    const row = byId.get(n.node_id);
    if (row.reaction.source === "recomputed") continue;
    // Without per-process terms the reaction is what the ledger leaves: storage minus net transport.
    row.reaction = {source:fixed(n) ? "fixed" : "balance", total:row.storage === null ? null : row.storage - net(n.node_id), processes:[]};
  }
  let residual = 0, checked = false;
  for (const n of internal) {
    const row = byId.get(n.node_id);
    if (row.storage === null || row.reaction.source === "balance" || row.reaction.source === "fixed") { row.residual = null; continue; }
    row.residual = row.storage - net(n.node_id) - row.reaction.total;
    residual += row.residual;
    checked = true;
  }
  return {run_id, component:key, components, mode:window ? "window" : "point", index, time_h:t[index],
    ...(window && {from_index:first, from_time_h:t[first]}), count:t.length,
    sha256:artifact.checksum, object_key:artifact.object_key, revision:record.source_revision,
    concentration_unit:unit, amount_unit:amountUnit, unit:window ? amountUnit : amountUnit + "/h",
    ...(native && {quantity_kind:native.kind}),
    reaction_source:source, ...(note && {reaction_note:note}),
    nodes, flows, residual:checked ? residual : null};
}

/**
 * Per-process reaction terms of `keys` in each UDM node at each saved point, from one worker call:
 * get(node) → {volumes, rows[point][process][column(key)]}. A node is evaluated whole, so asking
 * for every component of a composite costs what one component does.
 */
async function processTerms(projects, {series, job}, nodes, points, keys) {
  const components = job.payload.component_schema.components;
  const input = nodes.map(n => ({names:components, node:n, components:keys,
    volumes:points.map(i => read(series.node_data[n.node_id]?.volume, i, n.node_id + "/volume")),
    concentrations:points.map(i => components.map(k => read(series.node_data[n.node_id]?.[k], i, n.node_id + "/" + k)))}));
  const cells = points.length * keys.length * nodes.reduce((s, n) => s + n.udm_processes.length, 0);
  const out = await reactionWorker(projects, "--reaction-series", input, {timeout:60000, maxBuffer:(1 << 20) + 32 * cells});
  const valid = Array.isArray(out) && out.length === nodes.length && out.every((rows, j) => Array.isArray(rows) &&
    rows.length === points.length && rows.every(r => Array.isArray(r) && r.length === nodes[j].udm_processes.length &&
      r.every(c => Array.isArray(c) && c.length === keys.length && c.every(Number.isFinite))));
  if (!valid) throw new Fault("REACTION_UNAVAILABLE", 422, "NumPy 复算返回了无法识别的反应项");
  const byNode = new Map(nodes.map((n, j) => [n.node_id, {volumes:input[j].volumes, rows:out[j]}]));
  return {get:id => byNode.get(id), column:k => keys.indexOf(k)};
}

/**
 * A composite is linear in its components, so its graph is the weighted sum of theirs: a node's
 * terms use that node's coefficient, a flow uses its source's, as the flow carries the source's
 * water. A parameter that differs between pools shows up as a residual where their water meets.
 */
async function compositeSankey(runs, entry, {composite, component, ...q}, projects) {
  if (component !== undefined) throw new Fault("INVALID_QUERY", 422, "组分和合成量只能选一个");
  const shape = compositeShapeError(composite);
  if (shape) throw new Fault("INVALID_QUERY", 422, shape);
  if (typeof q.run_id !== "string" || !uuid.test(q.run_id)) throw new Fault("INVALID_QUERY", 422, "请选择运行、有效的保存点，以及早于该点的起点");
  const data = runs.result(entry, q.run_id), payload = data.job.payload;
  const keys = materialSelection(payload), kinds = payload.component_schema.quantity_kinds;
  const fields = new Map(componentFields(data.model.editor).map(f => [f.key, f]));
  let aliases;
  try { aliases = basisAliases([...fields.values()], kinds); } catch { aliases = basisAliases([], kinds); }
  const numerator = k => {
    if (!keys.includes(k)) return undefined;
    const native = frozenMeasure(payload, k);
    if (native) return "custom:" + native.kind.key;
    const f = fields.get(k);
    return concentrationNumerator(concentrationUnit(payload, k), isBsm1(payload) ? "" : f?.basis_key ?? f?.basis ?? "", aliases);
  };
  const holders = name => payload.nodes.filter(n => Object.hasOwn(n.udm_parameter_values ?? {}, name));
  const parameter = name => {
    const list = holders(name);
    if (!list.length) return null;
    const unit = list.map(n => (n.udm_model_snapshot?.parameters ?? []).find(p => p.name === name)?.unit).find(u => typeof u === "string");
    return unit ? {unit} : {};
  };
  const plan = planComposite(composite, {numerator, parameter, aliases});
  if (plan.errors.length) throw new Fault("INVALID_QUERY", 422, composite.label + "：" + plan.errors.join("；"));
  const target = plan.target, targetKind = target.split(":")[0];
  const custom = targetKind === "custom" ? aliases.registry.kinds.get(target.slice(7)) : null;
  const display = custom ? custom.report_unit ?? custom.base_unit : targetKind === "amount" ? "mol" : "g";
  const targetFactor = custom ? quantity(display, "", aliases)?.scale ?? 1 : 1;

  // A parameter is read where the quantity sits; a node without it (a settler layer, an inlet)
  // uses the value every pool shares.
  const coefficient = (t, nodeId) => {
    if (typeof t.coefficient === "number") return t.coefficient * t.scale;
    const own = payload.nodes.find(n => n.node_id === nodeId);
    const legacy = n => n.udm_definitions ? 1 : quantity((n.udm_model_snapshot?.parameters ?? []).find(p => p.name === t.coefficient)?.unit ?? "1", "", aliases)?.scale ?? 1;
    if (own && Object.hasOwn(own.udm_parameter_values ?? {}, t.coefficient)) return own.udm_parameter_values[t.coefficient] * legacy(own);
    const values = holders(t.coefficient).map(n => n.udm_parameter_values[t.coefficient] * legacy(n));
    if (values.every(v => Math.abs(v - values[0]) <= 1e-12 * Math.max(1, Math.abs(values[0])))) return values[0];
    throw new Fault("INVALID_QUERY", 422, t.coefficient + " 在各反应池取值不同，无法确定 " + nodeId + " 处的系数");
  };
  // All terms share one worker call; a failure there falls back to the balance in every term.
  let shared;
  const reactions = (projects, data, nodes, points) => (shared ??= processTerms(projects, data, nodes, points, plan.terms.map(t => t.component)));
  const replies = [];
  for (const t of plan.terms) replies.push(await componentSankey(runs, entry, {...q, component:t.component}, projects, reactions));
  const first = replies[0];
  const weight = (j, nodeId) => coefficient(plan.terms[j], nodeId) * (frozenMeasure(payload, plan.terms[j].component)?.reportFactor ?? 1) / targetFactor;

  const flows = new Map();
  replies.forEach((r, j) => {
    for (const f of r.flows) {
      const row = flows.get(f.id) ?? {...f, value:0};
      row.value += weight(j, f.from) * f.value;
      flows.set(f.id, row);
    }
  });
  const sumOf = (pick, id) => {
    let s = 0;
    for (let j = 0; j < replies.length; j++) {
      const v = pick(replies[j].nodes.find(n => n.id === id));
      if (v === null || v === undefined) return null;
      s += weight(j, id) * v;
    }
    return s;
  };
  let residual = 0, checked = false;
  const nodes = first.nodes.map(n => {
    if (n.role !== "internal") return n;
    const rows = replies.map(r => r.nodes.find(x => x.id === n.id));
    const sources = new Set(rows.map(x => x.reaction.source));
    let reaction;
    if (sources.size === 1 && sources.has("recomputed"))
      reaction = {source:"recomputed", processes:n.reaction.processes.map(p => ({...p, value:sumOf(x => x.reaction.processes[p.index].value, n.id)}))};
    else if (sources.size === 1 && sources.has("none")) reaction = {source:"none", total:0, processes:[]};
    else reaction = {source:sources.size === 1 && sources.has("fixed") ? "fixed" : "balance", total:sumOf(x => x.reaction.total, n.id), processes:[]};
    if (reaction.source === "recomputed") reaction.total = reaction.processes.reduce((s, p) => s + p.value, 0);
    const row = {...n, inventory:sumOf(x => x.inventory, n.id), storage:sumOf(x => x.storage, n.id), reaction,
      residual:reaction.source === "balance" || reaction.source === "fixed" ? null : sumOf(x => x.residual, n.id)};
    if (n.initial !== undefined) row.initial = sumOf(x => x.initial, n.id);
    if (row.residual !== null) { residual += row.residual; checked = true; }
    return row;
  });
  const sources = new Set(replies.map(r => r.reaction_source));
  const note = replies.find(r => r.reaction_note)?.reaction_note;
  const {quantity_kind:_kind, reaction_note:_note, ...rest} = first;
  return {...rest, component:composite.id, components:keys,
    quantity:{id:composite.id, label:composite.label, unit:composite.unit, terms:plan.terms.map(t => t.component)},
    concentration_unit:composite.unit, amount_unit:display, unit:first.mode === "window" ? display : display + "/h",
    ...(custom && {quantity_kind:custom}),
    reaction_source:sources.has("balance") ? "balance" : sources.has("recomputed") ? "recomputed" : "none", ...(note && {reaction_note:note}),
    nodes, flows:[...flows.values()], residual:checked ? residual : null};
}

/**
 * The fate of one quantity for the chat model: the result card's table rows (same keys) for the
 * plant, a canvas zone or one node, at one saved point or over a window from from_h, with B–F read
 * at A's time. Zones and composites are the current project's, as the card uses them.
 */
export async function sankeyRows(runs, entry, a, comparisons, q, base, respond) {
  if (q.metric !== undefined || q.to_h !== undefined) throw new Fault("INVALID_QUERY", 422, "sankey 只按组分或合成量、保存点和可选起点 from_h 查询");
  if (q.component !== undefined && q.composite !== undefined)
    throw new Fault("INVALID_QUERY", 422, "组分和合成量只能选一个");
  const ts = a.series.timestamps;
  const index = q.index ?? ts.findIndex(t => Math.abs(t - q.time_h) <= tolerance);
  if (index < 0 || index >= ts.length) throw new Fault("POINT_NOT_FOUND", 422, "没有与此时刻对应的保存点");
  const project = runs.projects.read(entry);
  let what = {component:q.component};
  if (q.composite !== undefined) {
    const list = compositesOf(project.editor), def = list.find(c => c.id === q.composite);
    if (!def) throw new Fault("INVALID_QUERY", 422, "当前项目没有合成量 " + q.composite + (list.length ? "；可用：" + list.map(c => c.id + "（" + c.label + "）").join("、") : ""));
    what = {composite:def};
  }
  const from = q.from_h === undefined ? {} : {from_h:q.from_h};
  const A = await sankeyPoint(runs, entry, {run_id:q.run_id, ...what, index, ...from});

  // The scope: every internal node, one canvas zone (by ID or name), or one internal node.
  const internal = r => r.nodes.filter(n => n.role === "internal").map(n => n.id);
  const zones = zonesOf(project.editor);
  let scope = {kind:"plant", label:"全厂"}, pick = internal;
  if (q.object_id !== undefined) {
    const node = A.nodes.find(n => n.id === q.object_id), zone = zones.find(z => z.id === q.object_id || z.label === q.object_id);
    if (node?.role === "internal") {
      scope = {kind:"node", id:node.id, label:node.label};
      pick = r => internal(r).filter(id => id === node.id);
    } else if (zone) {
      scope = {kind:"zone", id:zone.id, label:zone.label};
      pick = r => internal(r).filter(id => zone.node_ids.includes(id));
      if (!pick(A).length) throw new Fault("INVALID_QUERY", 422, "分区 " + zone.label + " 中没有此运行的内部节点");
    } else throw new Fault("INVALID_QUERY", 422, "object_id 须为内部节点 ID 或画布分区的 ID、名称；不填为全厂");
  }
  const analyse = r => fate(r, new Set(pick(r)));
  const fa = analyse(A);

  const letters = "BCDEF";
  const others = [];
  for (const [k, c] of comparisons.entries()) {
    const head = {letter:letters[k], run_id:c.run_id};
    if (c.status) { others.push({...head, status:c.status, reason:c.reason}); continue; }
    const bt = c.data.series.timestamps, j = bt.findIndex(t => Math.abs(t - A.time_h) <= tolerance);
    if (j < 0) { others.push({...head, status:"unavailable", reason:"没有与 A 的 " + A.time_h + " h 对齐的保存点"}); continue; }
    try {
      const r = await sankeyPoint(runs, entry, {run_id:c.run_id, ...what, index:j, ...from});
      if (!pick(r).length) others.push({...head, status:"not_comparable", reason:"此运行中没有" + scope.label + "的内部节点"});
      else if (r.amount_unit !== A.amount_unit) others.push({...head, status:"not_comparable", reason:"物质单位 " + r.amount_unit + " 与 A 的 " + A.amount_unit + " 不同"});
      else others.push({...head, status:"ok", reply:r, fate:analyse(r)});
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      others.push({...head, status:"unavailable", reason:e.message || e.code});
    }
  }
  const ok = others.filter(o => o.status === "ok");
  const merged = mergeRows([fa, ...ok.map(o => o.fate)].map(fateRows));
  const rows = merged.map(m => {
    const [value, ...rest] = m.values;
    return {section:m.section, key:m.key, name:m.name, value,
      ...(others.length && {groups:others.map(o => {
        if (o.status !== "ok") return {letter:o.letter, status:o.status};
        const v = rest[ok.indexOf(o)];
        return {letter:o.letter, value:v, delta:v - value, percent:value ? 100 * (v - value) / Math.abs(value) : null};
      })})};
  });
  const summary = (r, f) => ({index:r.index, time_h:r.time_h, ...(r.mode === "window" && {from_index:r.from_index, from_time_h:r.from_time_h}),
    total_sources:f.total, residual:f.residual, closure_percent:f.residual === null || !f.total ? null : 100 * f.residual / f.total});
  base.selection = {
    ...(A.quantity ? {composite:A.quantity} : {component:A.component}), scope, mode:A.mode, ...summary(A, fa),
    unit:A.unit, amount_unit:A.amount_unit, reaction_source:A.reaction_source, ...(A.reaction_note && {reaction_note:A.reaction_note}),
    // Without per-process terms a node's reaction is its ledger remainder, named after the node.
    split_by_process:fa.split, minor_share:minorShare,
  };
  if (others.length) base.comparisons = others.map(({reply, fate:f, ...o}) => ({...o, ...(reply && summary(reply, f))}));
  return respond(rows);
}
