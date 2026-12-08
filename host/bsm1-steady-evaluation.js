// Evaluation only. Model compilation and integration never consume these role names.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { plant, reference, case_sha256, reference_sha256, bsm1Comparison, hasIdentityTransform } from "./bsm1.js";
import { effectiveParameter } from "../shared/udm-units.js";
import { catalogEntry } from "./input-catalog.js";
import source from "../shared/steady-reference/source.json" with {type:"json"};

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}
const same = (left, right) => JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
const asm = catalogEntry("bsm1.asm1");
function infer(p) {
  const types = type => p.nodes.filter(n => n.node_type === type).map(n => n.node_id);
  const edges = p.edges, transfers = (p.formula_transfers ?? []).flatMap(g => g.edges);
  const reactors = types("udm"), layers = types("tank"), outlets = types("output");
  function one(items, label) {
    if (items.length !== 1) throw Error(label + " 需要唯一对象，实际 " + items.length);
    return items[0];
  }
  const feed = one(types("input"), "进水");
  if (reactors.length !== 5 || layers.length !== 10 || outlets.length !== 2)
    throw Error("需要五个 UDM 池、十个层槽及两个排口");
  const downstream = (list, from, allowed) => list.filter(e => e.source_node_id === from && allowed.includes(e.target_node_id)).map(e => e.target_node_id);
  const roles = { feed }, used = new Set();
  let previous = feed;
  for (let i=1; i<=5; i++) {
    const current = one(downstream(edges, previous, reactors).filter(id=>!used.has(id)), "R"+i+" 水力上游");
    roles["R"+i] = current; used.add(current); previous = current;
  }
  roles.L1 = one(layers.filter(id => !transfers.some(e => e.target_node_id === id)), "沉降顶层");
  for (let i=2; i<=10; i++)
    roles["L"+i] = one(downstream(transfers, roles["L"+(i-1)], layers), "L"+i+" 沉降界面");
  roles.effluent = one(downstream(edges, roles.L1, outlets), "上清出水");
  roles.waste = one(downstream(edges, roles.L10, outlets), "剩余污泥");
  if (new Set(Object.values(roles)).size !== 18 || transfers.length !== 9 || edges.length !== plant.edges.length)
    throw Error("工艺角色、19 条水力边或 9 条沉降界面不完整");
  for (const e of plant.edges) one(edges.filter(v => v.source_node_id === roles[e.source_node_id] &&
    v.target_node_id === roles[e.target_node_id]), e.source_node_id+" → "+e.target_node_id);
  return roles;
}
function normalizedReaction(node) {
  const aliases = Object.fromEntries((node.udm_variable_bindings ?? []).map(b => [b.local_var,b.canonical_var]));
  const formula = text => text.replace(/[a-zA-Z_][a-zA-Z_0-9]*/g, k=>aliases[k] ?? k).replace(/\s+/g,"");
  return {
    definitions: (node.udm_definitions ?? []).map(d=>[d.name,formula(d.expr)]),
    processes: (node.udm_processes ?? []).map(p=>[formula(p.rate_expr),Object.fromEntries(
      Object.entries({...p.stoich,...p.stoich_expr}).map(([k,v])=>[aliases[k] ?? k, formula(String(v))]))]),
    parameters:node.udm_parameter_values,
  };
}
function standardReaction(role) {
  const c=asm.candidate;
  return normalizedReaction({udm_definitions:c.definitions,udm_processes:c.processes,
    udm_parameter_values:Object.fromEntries(c.parameters.map(p=>[p.name,
      effectiveParameter({...p,override:asm.profiles[role][p.name]}, c.time_conversion)]))});
}
function transportDefinition(group, idToRole) {
  const {group_id: _id, edges: _edges, ...definition} = group;
  return {...definition,bindings:Object.fromEntries(Object.entries(group.bindings).map(([key,b])=>
    [key,{...b,at:idToRole.get(b.at) ?? b.at}]))};
}
export function steadyEvaluation(p) {
  if (p.job_type !== "simulation.udm.v1" || p.metadata?.benchmark ||
      !p.nodes.some(n=>n.udm_model_snapshot) ||
      (p.nodes.filter(n=>n.node_type==="udm").length!==5 && p.nodes.filter(n=>n.node_type==="tank").length!==10)) return null;
  let roles;
  try { roles=infer(p); } catch (error) { return {issues:[error.message]}; }
  if (!plant.component_schema.components.every(k=>p.component_schema.components.includes(k)))
    return {issues:["稳态评价缺少组分 "+plant.component_schema.components.filter(k=>!p.component_schema.components.includes(k)).join("、")]};
  const actual = Object.fromEntries(p.nodes.map(n=>[n.node_id,n]));
  const inverse = new Map(Object.entries(roles).map(([role,id])=>[id,role]));
  const differences=[], signature={};
  function compare(key, value, expected) {
    signature[key]=value;
    if (!same(value,expected)) differences.push(key);
  }
  compare("组分", [...p.component_schema.components].sort(), [...plant.component_schema.components].sort());
  compare("单位", p.component_schema.units, Object.fromEntries(catalogEntry("bsm1.components").fields.map(f=>[f.key,f.unit])));
  for (const ref of plant.nodes) {
    const role=ref.node_id, node=actual[roles[role]];
    compare(role+".初态",[node.initial_volume,node.initial_concentrations],[ref.initial_volume,ref.initial_concentrations]);
    if (ref.node_type==="udm") compare(role+".反应",normalizedReaction(node),standardReaction(role));
  }
  for (const ref of plant.edges) {
    const edge=p.edges.find(e=>e.source_node_id===roles[ref.source_node_id] && e.target_node_id===roles[ref.target_node_id]);
    const key=ref.edge_id+".流量";
    signature[key]=edge.flow_rate;
    if (Math.abs(edge.flow_rate-ref.flow_rate)>1e-10*Math.max(1,ref.flow_rate)) differences.push(key);
    if (!hasIdentityTransform(edge)) {
      const field = ref.edge_id + ".浓度变换";
      differences.push(field);
      signature[field] = edge.concentration_transform;
    }
  }
  const original=plant.formula_transfers[0];
  for (const group of p.formula_transfers) for (const edge of group.edges) {
    const layer=inverse.get(edge.source_node_id);
    const ref=original.edges.find(e=>e.source_node_id===layer);
    compare(layer+".沉降",[transportDefinition(group,inverse),edge.parameters],
      [transportDefinition(original,new Map()),ref?.parameters]);
  }
  const forcing = p.hydraulics?.inlets.filter(n=>n.forcing) ?? [];
  if (forcing.length) compare("时变进水",forcing.map(n=>[inverse.get(n.node_id),n.forcing]),[]);
  return {roles,issues:[],standard_inputs:differences.length===0,differences,process_sha256:hash(JSON.stringify(sorted(signature)))};
}
let packed;
function referenceStates() {
  if (!packed) {
    if (source.case_sha256 !== case_sha256 || source.reference_sha256 !== reference_sha256)
      throw Error("模板稳态轨迹与当前算例或终值参考版本不一致");
    const gz=readFileSync(new URL("../shared/steady-reference/trajectory.f64.gz",import.meta.url));
    if (hash(gz)!==source.sha256) throw Error("模板稳态参考轨迹摘要错误");
    const size=source.nodes.length*source.fields.length*source.points*8;
    packed=gunzipSync(gz,{maxOutputLength:size});
    if (packed.length!==size) { packed=undefined; throw Error("模板稳态参考轨迹长度错误"); }
  }
  return packed;
}
export function compareTrajectory(series, roles) {
  const data=referenceStates(), times=series.timestamps;
  const complete=times.length===source.points && times.every((t,i)=>t===i);
  let maxAbs=0, worst=0, failures=0, values=0, first=null;
  for (const [n,role] of source.nodes.entries()) for (const [k,key] of source.fields.entries()) {
    const row=series.node_data[roles[role]]?.[key];
    if (!row) return {passed:false, first_error:{role,component:key,reason:"缺少列"}};
    for (let t=0;t<Math.min(times.length,source.points);t++) {
      if (times[t]!==t) break;
      const ref=data.readDoubleLE(((n*source.fields.length+k)*source.points+t)*8), value=row[t];
      const d=Math.abs(value-ref), limit=10*source.tolerance*(1+Math.abs(ref));
      if (!Number.isFinite(d) || d>limit) {
        failures++;
        if (!first || t<first.time_h) first={time_h:t,node:roles[role],role,component:key,value,reference:ref,limit};
      }
      maxAbs=Math.max(maxAbs,d); worst=Math.max(worst,d/limit); values++;
    }
  }
  return {passed:complete && !failures,complete,points:times.length,values,failures,max_abs:maxAbs,max_limit_fraction:worst,
    first_error:first,reference_run_id:source.run_id,reference_artifact_sha256:source.artifact_sha256,tolerance:source.tolerance};
}
export function authoredComparison(data,evaluation=steadyEvaluation(data.job.payload)) {
  if (!evaluation?.roles) throw Error(evaluation?.issues?.join(" · ") ?? "当前项目缺少标准五池评价角色");
  const meta={reference,reference_sha256,standard_inputs:evaluation.standard_inputs};
  const result=bsm1Comparison(data,evaluation.roles,meta);
  const trajectory=compareTrajectory(data.series,evaluation.roles);
  const parameters=data.job.payload.parameters;
  trajectory.settings_match=parameters.solver_method===source.solver_method &&
    parameters.tolerance===source.tolerance && (parameters.max_step_h ?? null)===(source.max_step_h ?? null);
  trajectory.passed &&= trajectory.settings_match;
  return {rows:result.rows,benchmark:{...result.benchmark, evaluation,trajectory,transport:data.replay ?? null,
    passed:!!(result.benchmark.passed && trajectory.passed && data.replay?.passed)}};
}
