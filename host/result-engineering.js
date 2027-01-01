import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { requireMaterial } from "./frozen-units.js";
import { intensive } from "../shared/intensive.js";
import { Fault } from "../shared/fault.js";
import { concentrationNumerator } from "../shared/udm-units.js";
import { selection, measure, evidence, edgePoint, frozenMeasure, transferRateUnit, frozenBasis, concentrationUnit, transformEvidence, finite, invalid, pointer } from "./result-metrics.js";

export const engineeringFields = ["source_edges", "product_edges", "product_outlet", "product_components", "business_factor", "assumption", "estimate_terms", "quantity_label"];
const exec = promisify(execFile);
const displayNumber = n => Number(n.toPrecision(12)).toString();

async function reactionPoints(data, terms, index, projects) {
  const p = data.job.payload, names = p.component_schema.components;
  if (terms.length && data.record.engine !== "numpy") invalid("当前运行的引擎不支持冻结 UDM 反应项复算");
  const input = terms.map(({node_id, component}) => {
    const node = p.nodes.find(n => n.node_id === node_id);
    if (node?.node_type !== "udm" || !node.udm_model_snapshot || !names.includes(component))
      invalid("请选择冻结运行中已绑定 UDM 的内部节点和组分：" + node_id);
    return {names, node, component, volume:data.series.node_data[node_id].volume[index], concentrations:names.map(k => data.series.node_data[node_id][k][index])};
  });
  if (!input.length) return [];
  const rates = await reactionWorker(projects, "--reaction-point", input, {timeout:20000, maxBuffer:16384});
  if (!Array.isArray(rates) || rates.length !== terms.length || !rates.every(Number.isFinite))
    throw new Fault("REACTION_UNAVAILABLE", 422, "无法用当前 NumPy 环境复算冻结反应定义");
  return rates;
}

// Frozen UDM equations are evaluated by the shipped NumPy worker, never in Node.
export async function reactionWorker(projects, flag, input, {timeout, maxBuffer}) {
  const runtime = projects?.runtime?.();
  const python = projects?.runtime ? runtime?.python : process.env.AW_PYTHON;
  if (!python || !path.isAbsolute(python)) throw new Fault("ENV_NOT_READY", 503, "复算反应项需要 NumPy 计算环境");
  try {
    const child = exec(python, [fileURLToPath(new URL("./numpy_worker.py", import.meta.url)), flag], {
      timeout, maxBuffer, signal:projects?.signal, windowsHide:true, env:{PATH:process.env.PATH, PYTHONUTF8:"1", PYTHONNOUSERSITE:"1", PYTHONDONTWRITEBYTECODE:"1",
        PYTHONPATH:runtime?.protected ? "" : fileURLToPath(new URL("../core/", import.meta.url))},
    });
    child.child.stdin.on("error", () => {});
    child.child.stdin.end(JSON.stringify(input));
    return JSON.parse((await child).stdout);
  } catch {
    throw new Fault("REACTION_UNAVAILABLE", 422, "无法用当前 NumPy 环境复算冻结反应定义");
  }
}

function edgeOperands(data, id, component, index) {
  const n = data.job.payload.edges.findIndex(e => e.edge_id === id);
  if (n < 0) invalid("冻结运行中缺少水力边：" + id);
  const e = data.job.payload.edges[n], x = edgePoint(data,{component},e,index);
  return {edge_id:id, from:e.source_node_id, to:e.target_node_id, component, ...x, flux_unit:transferRateUnit(data.job.payload,component),
    concentration_unit:concentrationUnit(data.job.payload, component), flow_path:"/edge_data/"+pointer(id)+"/flow_rate/"+index,
    concentration_path:nodePath(e.source_node_id,component,index), ...transformEvidence(e,n,component)};
}

function checkedEdges(ids, payload, label) {
  if (ids === undefined) return null;
  if (!Array.isArray(ids) || !ids.length || ids.length > payload.edges.length || new Set(ids).size !== ids.length)
    invalid("请选择不重复的" + label + "水力边");
  return ids.map(id => {
    const edge = payload.edges.find(e => e.edge_id === id);
    if (!edge) invalid("冻结运行中缺少" + label + "水力边：" + id);
    return edge;
  });
}

async function termOperands(data, terms, index, projects, kind) {
  const reactionTerms = terms.filter(t => t.node_id !== undefined);
  const rates = await reactionPoints(data, reactionTerms, index, projects);
  const reactions = new Map(reactionTerms.map((t,i) => [t,rates[i]]));
  return terms.map(t => {
    if (t.edge_id !== undefined) {
      const edge = edgeOperands(data,t.edge_id,t.component,index);
      return {...t, ...edge, source:"hydraulic", net_rate:edge.flux, rate_unit:"g/h"};
    }
    const native = frozenMeasure(data.job.payload,t.component);
    const n = data.job.payload.nodes.findIndex(n => n.node_id === t.node_id);
    const volume = data.series.node_data[t.node_id].volume[index], rate = reactions.get(t);
    return {...t, source:"reaction", net_rate:finite(rate*volume), rate_unit:native ? native.kind.base_unit + "/h" : kind(t.component) === "mass" ? "g/h" : "mol/h",
      concentration_rate:rate, concentration_rate_unit:concentrationUnit(data.job.payload,t.component)+"/h",
      volume_m3:volume, model_hash:data.job.payload.nodes[n].udm_model_hash,
      node_data_path:"/node_data/"+pointer(t.node_id), volume_path:nodePath(t.node_id,"volume",index), job_node_path:"/payload/nodes/"+n};
  });
}

const labels = {concentration:"浓度", inventory:"节点库存", inflow:"节点水力流入", outflow:"节点水力流出", reaction:"节点净反应生成量",
  throughput:"边界组分输送量", specific_load:"单位产品输送负荷", business_concentration:"业务浓度换算",
  stoichiometric_estimate:"外部计量估算"};

export async function engineeringPoint(data, q, index, projects, respond) {
  const p = data.job.payload, names = p.component_schema.components, metric = q.metric;
  const component = q.component, id = q.object_id;
  if (metric!=="concentration") requireMaterial(p,component);
  if (Array.isArray(q.product_components)) for (const key of q.product_components) requireMaterial(p,key);
  if (Array.isArray(q.estimate_terms)) for (const t of q.estimate_terms) requireMaterial(p,t?.component);
  const flowMetric = metric === "throughput" || metric === "specific_load";
  const sources = checkedEdges(q.source_edges,p,"分子边界");
  if (sources && (!flowMetric || id !== undefined)) invalid("使用分子水力边时请选择输送量或单位产品负荷，并省略 object_id");
  if (typeof metric !== "string" || !Object.hasOwn(labels, metric)) invalid("请选择工程指标：" + Object.keys(labels).join("、"));
  const estimate = metric === "stoichiometric_estimate", business = metric === "business_concentration";
  if ((business || estimate) && (typeof q.assumption !== "string" || !q.assumption.trim() || q.assumption.length > 400))
    invalid("请填写换算假设和来源（最多 400 字）");
  if ((q.business_factor !== undefined && !business) || (q.assumption !== undefined && !business && !estimate) ||
      (!estimate && (q.estimate_terms !== undefined || q.quantity_label !== undefined)) ||
      (estimate && (component !== undefined || id !== undefined))) invalid("输入字段与工程指标不匹配");
  if (!estimate && (!names.includes(component) || (!sources && typeof id !== "string"))) invalid("请选择冻结组分和具体节点或排口");
  const node = p.nodes.find(n => n.node_id === id);
  if (!estimate && !sources && !node) invalid("冻结运行中没有该节点");
  const rows = [];
  const unitOf = k => concentrationUnit(p,k);
  function kind(k) {
    const native = frozenMeasure(p,k);
    if (native) return "custom:" + native.kind.key;
    const key = concentrationNumerator(unitOf(k));
    if (!key) invalid("无法确认组分的质量或摩尔单位：" + k);
    return key.startsWith("mass:") ? "mass" : "amount";
  }
  const native = !estimate && frozenMeasure(p,component);
  const factor = native?.reportFactor ?? 1;
  const byMass = !estimate && !intensive(p.component_schema,component) && kind(component) === "mass";
  const selectedBasis = (k, target) => frozenBasis(data,k,target) || null;
  const nodeSelection = !estimate && !!node && selection(data,{metric:"node",component,object_id:id});
  let basis = nodeSelection ? selectedBasis(component,nodeSelection) : null;
  let value, unit, formula, reason, boundary = sources ? q.source_edges.join("+") : id, label = labels[metric];
  function boundaryLoad(outlet, edges, k, role) {
    if (!names.includes(k)) invalid("冻结工况中缺少组分 " + k);
    const m = frozenMeasure(p,k), divisor = m?.reportFactor ?? (kind(k) === "mass" ? 1000 : 1);
    if (edges) {
      let load = 0;
      for (const edge of edges) {
        const e = edgeOperands(data,edge.edge_id,k,index);
        load = finite(load + e.flux/divisor);
        rows.push({...e, role, load:e.flux/divisor, load_unit:(m?.display ?? (kind(k) === "mass" ? "kg" : "mol")) + "/h",
          ...(!m && kind(k) === "mass" && {load_kg_h:e.flux/1000})});
      }
      return load;
    }
    const sel = selection(data,{metric:"load",component:k,object_id:outlet});
    const load = measure(data,sel,index);
    rows.push({role, outlet, component:k, value:load, unit:sel.unit, basis:selectedBasis(k,sel)});
    rows.push(...evidence(data,sel,index,"A").map(e => ({role, component:k, ...e})));
    return load;
  }
  const productEdges = checkedEdges(q.product_edges,p,"产品边界");
  const denominator = !!productEdges || q.product_outlet !== undefined || q.product_components !== undefined;
  if (denominator && !estimate && metric !== "specific_load") invalid("该指标不使用产品分母");
  if (metric === "specific_load" || denominator) {
    const outlet = q.product_outlet;
    if ((outlet !== undefined && typeof outlet !== "string") || (outlet === undefined) === (productEdges === null) ||
        !Array.isArray(q.product_components) || !q.product_components.length ||
        q.product_components.length > names.length || new Set(q.product_components).size !== q.product_components.length)
      invalid("请选择产品排口和不重复的产品组分");
  }
  const operands = [];
  if (metric === "inventory") {
    if (node.is_inlet || node.is_outlet) invalid("库存需要内部节点");
    const r = data.series.node_data[id], c = r[component][index], v = r.volume[index];
    value = finite(c*v/factor); unit = native?.display ?? (byMass ? "g" : "mol"); formula = "C × V";
    operands.push(displayNumber(c)+" "+unitOf(component)+" × "+displayNumber(v)+" m³");
    rows.push({concentration:c, concentration_unit:unitOf(component), volume_m3:v,
      concentration_path:nodePath(id,component,index), volume_path:nodePath(id,"volume",index)});
  } else if (metric === "inflow" || metric === "outflow") {
    const incoming = metric === "inflow";
    const edges = p.edges.filter(e => (incoming ? e.target_node_id : e.source_node_id) === id);
    value = 0; unit = native ? native.display + "/h" : byMass ? "g/h" : "mol/h"; formula = "Σ[Q × (aC + b)]";
    for (const edge of edges) {
      const e = edgeOperands(data,edge.edge_id,component,index);
      value = finite(value+e.flux/factor);
      rows.push(e);
    }
    operands.push("水力边 " + edges.length + " 条");
  } else if (flowMetric) {
    const sel = sources ? {metric:"load", boundary:sources} : selection(data,{metric:"load", component, object_id:id});
    basis = selectedBasis(component,sel);
    value = boundaryLoad(id,sources,component,"分子");
    unit = (native?.display ?? (byMass ? "kg" : "mol")) + "/h"; formula = "Σ[Q × (aC + b)]" + (byMass ? " / 1000" : "");
    operands.push("边界输送负荷 "+value+" "+unit);
    if (byMass && metric === "throughput") { value = finite(value/1000); unit = "t/h"; formula += " / 1000"; }
  } else if (business || metric === "concentration") {
    if (business && native) invalid("此组分使用项目计量表，请选择浓度或库存读取冻结换算");
    if (business && (!Number.isFinite(q.business_factor) || q.business_factor <= 0)) invalid("请给出每单位模型浓度对应的元/m³ 正换算系数");
    const sel = selection(data,{metric:node.is_outlet ? "effluent" : "node", component, object_id:id});
    const raw = measure(data,sel,index);
    value = raw === null ? null : business ? finite(raw*q.business_factor) : raw;
    unit = business ? "元/m³" : sel.unit;
    if (raw === null) reason = "排口流量为零";
    basis = selectedBasis(component,sel);
    label = sel.intensive ? sel.intensive.quantity==="temperature" ? "温度" : "水龄" : business ? label : node.is_outlet ? "排口流量加权浓度" : "节点存储浓度";
    formula = (node.is_outlet ? "Σ[Q × (aC + b)] / ΣQ" : "C") + (business ? " × 业务换算系数" : "");
    if (business) {
      operands.push("模型浓度 " + (raw ?? "无流量") + " " + sel.unit);
      rows.push({concentration:raw, concentration_unit:sel.unit, factor:q.business_factor, factor_unit:"(元/m³)/(" + sel.unit + ")"});
    }
    rows.push(...evidence(data,sel,index,"A"));
  } else {
    const terms = estimate ? q.estimate_terms : [{node_id:id,component,factor:1}];
    if (!Array.isArray(terms) || !terms.length || terms.length > 16 || terms.some(t => !t || typeof t !== "object" ||
      Object.keys(t).some(k => !["node_id","edge_id","component","factor"].includes(k)) || !names.includes(t.component) ||
      (t.node_id === undefined) === (t.edge_id === undefined) || typeof (t.node_id ?? t.edge_id) !== "string" || !Number.isFinite(t.factor) || (estimate && kind(t.component) !== "mass")))
      invalid("估算需提供 1–16 个反应节点或水力边及有符号质量换算系数");
    if (estimate && (typeof q.quantity_label !== "string" || !q.quantity_label.trim() || q.quantity_label.length > 64))
      invalid("请填写估算对象名称");
    const termsRead = await termOperands(data,terms,index,projects,kind);
    value = finite(termsRead.reduce((sum,t) => sum + t.net_rate*t.factor,0));
    unit = estimate ? "t/h" : native ? native.display + "/h" : byMass ? "g/h" : "mol/h";
    if (native) value = finite(value / factor);
    const local = node?.udm_variable_bindings?.find(row => row.canonical_var === component)?.local_var;
    const totalRate = node?.udm_inventory_variables?.includes(local);
    formula = estimate ? "Σ[选定通量(g/h) × 有符号计量系数] / 1000000" : totalRate ? "Σ(ν × ρ)" : "V × Σ(ν × ρ)";
    if (estimate) {
      label += " · " + q.quantity_label;
      boundary = terms.map(t => (t.node_id ?? t.edge_id)+"/"+t.component).join("、");
    }
    for (const t of termsRead)
      operands.push(estimate ? (t.node_id ?? t.edge_id)+"/"+t.component+" · "+t.net_rate+" g/h × "+t.factor :
        t.volume_m3+" m³ × "+t.concentration_rate+" "+t.concentration_rate_unit);
    rows.push(...termsRead);
    if (estimate) value = finite(value/1e6);
  }
  if (native && factor !== 1) formula += " / " + factor;
  if (denominator) {
    const first = q.product_components[0], productKind = kind(first);
    const productMeasure = frozenMeasure(p,first);
    if (q.product_components.some(k => kind(k) !== productKind)) invalid("产品分母只能合计同一计量种类的组分");
    let product = 0;
    for (const k of q.product_components)
      product = finite(product + boundaryLoad(q.product_outlet,productEdges,k,"产品分母"));
    const productUnit = productMeasure?.display ?? (productKind === "mass" ? "t" : "mol");
    if (productKind === "mass") product /= 1000;
    rows.push({role:"产品分母合计", value:product, unit:productUnit + "/h"});
    const numerator = estimate ? finite(value*1000) : value;
    const numeratorUnit = estimate ? "kg" : unit.slice(0,-2);
    rows.push({role:"分子合计", value:numerator, unit:numeratorUnit + "/h"});
    value = product > 0 ? finite(numerator/product) : null;
    if (value === null) reason = "产品分母为零或负数";
    unit = numeratorUnit + "/" + productUnit;
    formula = "(" + formula + (estimate ? " × 1000" : "") + ") / 产品输送量(" + productUnit + "/h)";
    boundary += "，产品分母 " + (q.product_edges?.join("+") ?? q.product_outlet) + " / " + q.product_components.join("+");
  }
  const time = data.series.timestamps[index];
  const origin = business || estimate ? "external_assumption" : metric === "concentration" && !node.is_outlet && factor === 1 ? "saved" : "derived";
  const parts = [label + " · " + (value === null ? "无读数" : displayNumber(value)) + " " + unit, [component,boundary].filter(Boolean).join(" · "),
    {external_assumption:"外部假设换算", saved:"原始保存状态", derived:"冻结工况派生值"}[origin], formula, ...operands,
    !native && basis && "组分基准 " + basis, reason, q.assumption && "假设与来源 " + q.assumption,
    business && "换算系数 " + q.business_factor + " (元/m³)/(" + unitOf(component) + ")",
    denominator && "分子 " + rows.at(-1).value + " " + rows.at(-1).unit + "，分母 " + rows.at(-2).value + " " + rows.at(-2).unit,
    ...[...new Set([...(native ? [native.kind] : []),...(q.product_components ?? []).map(k => frozenMeasure(p,k)?.kind).filter(Boolean)])]
      .map(k => "冻结计量 · " + k.label + "（" + k.key + "） · 基准 " + k.base_unit +
        k.units.map(u => " · 1 " + u.symbol + " = " + u.factor + " " + k.base_unit + "（" + u.source + "）").join("")),
    "运行 " + data.record.run_id + " · 修订 " + data.record.source_revision + " · 保存点 " + index + " · " + time + " h",
    "产物 " + data.artifact.checksum];
  return respond({metric, label, origin, formula, component:component ?? null, object_id:id ?? null, boundary, basis, value, unit, index,
    time_h:time, ...(native && {quantity_kind:native.kind}), ...(reason && {reason}), ...(q.assumption && {assumption:q.assumption}), report:parts.filter(Boolean).join("\n")}, rows);
}

function nodePath(id,key,index) {
  return "/node_data/"+pointer(id)+"/"+pointer(key)+"/"+index;
}
