import { intensive, displayValue } from "../shared/intensive.js";
import { Fault } from "./projects.js";
import { bsm1ConcentrationUnit, isBsm1 } from "./bsm1.js";
import { componentFields } from "../shared/document.js";
import { basisAliases, basisKey, equivalentQuantity, loadUnit, molarConcentration } from "../shared/udm-units.js";
import { frozenBasis, frozenMeasure, frozenUnit } from "./frozen-units.js";
export { frozenBasis, frozenMeasure };
export const tolerance = 1e-6;
export function invalid(msg) {
  throw new Fault("INVALID_QUERY", 422, msg);
}
function incompatible(msg) {
  throw new Fault("NOT_COMPARABLE", 422, msg);
}
export function finite(n) {
  if (!Number.isFinite(n))
    throw new Fault("METRIC_OVERFLOW", 422, "指标运算超出有限数值范围");
  return n;
}
export const pointer = (key) =>
  String(key).replaceAll("~", "~0").replaceAll("/", "~1");
export function concentrationUnit(payload, key) {
  return isBsm1(payload) ? bsm1ConcentrationUnit(key) : intensive(payload.component_schema,key)?.unit ?? frozenUnit(payload, key);
}
export function transferRateUnit(payload,key) {
  if (intensive(payload.component_schema,key)) return "";
  return payload.component_schema.flux_units?.[key] ?? (molarConcentration(concentrationUnit(payload,key)) ? "mol/h" : "g/h");
}
export function catalogRows(data) {
  const p = data.job.payload,
    labels = new Map(
      data.model.editor.nodes.map((n) => [n.id, n.data.label ?? n.id]),
    );
  return [
    ...p.component_schema.components.map((id) => ({ kind: "component", id, ...intensive(p.component_schema,id), ...(frozenMeasure(p,id) && {quantity_kind:frozenMeasure(p,id).kind, solver_unit:concentrationUnit(p,id), authored_unit:p.component_schema.authored_units[id]}) })),
    ...(p.formula_transfers ?? []).flatMap(g => g.edges.map(e => ({kind:"transfer", id:e.edge_id,
      label:e.source_node_id + " → " + e.target_node_id, components:Object.keys(g.flux_g_h)}))),
    ...p.nodes.map((n) => ({
      kind: n.is_outlet && !p.edges.some(e => e.target_node_id === n.node_id) ? "reservoir" : n.node_type,
      id: n.node_id,
      label: labels.get(n.node_id) ?? n.node_id,
    })),
  ];
}
export function selection(data, q, comparison = false) {
  const p = data.job.payload,
    metric = q.metric ?? "node",
    component = q.component ?? p.component_schema.components[0];
  const reject = comparison ? incompatible : invalid;
  if (!p.component_schema.components.includes(component))
    reject("冻结工况中缺少组分 " + component);
  const cls=intensive(p.component_schema,component);
  if (cls && ["load","transfer"].includes(metric)) reject(component+" 为强度量，不计物料负荷或通量");
  const native = frozenMeasure(p,component);
  if (metric === "transfer") {
    const groups = p.formula_transfers ?? [];
    const group = groups.find(g => g.edges.some(e => e.edge_id === q.object_id));
    if (!group || !Object.hasOwn(group.flux_g_h,component)) reject("传质边或该边的通量组分不存在");
    const edge = group.edges.find(e => e.edge_id === q.object_id);
    return {metric, component, object_id:edge.edge_id, unit:native ? native.display + "/h" : transferRateUnit(p,component), native, boundary:[edge], nodeType:"transfer",
      group, groupIndex:groups.indexOf(group)};
  }
  if (metric === "edge") {
    const i=p.edges.findIndex(e=>e.edge_id===q.object_id);
    if (i<0) reject("冻结工况中缺少水流边 "+q.object_id);
    const e=p.edges[i];
    return {metric,component,object_id:e.edge_id,native,...(cls && {intensive:cls}),
      unit:native ? native.display+"/m³" : concentrationUnit(p,component),
      boundary:[{...e,input_index:i}],nodeType:"edge"};
  }
  if (!["node", "effluent", "load"].includes(metric))
    invalid("metric 应为 node、effluent、edge、load 或 transfer");
  const bsm1Boundary = metric !== "node" && isBsm1(p);
  const id = bsm1Boundary && q.object_id === "*" ? null : q.object_id ??
    (metric === "node"
      ? p.nodes.find((n) => ["tank", "udm"].includes(n.node_type))?.node_id
      : bsm1Boundary ? "effluent" : null);
  const node = p.nodes.find((n) => n.node_id === id);
  if (metric === "node" && !node) reject("冻结工况中缺少节点 " + id);
  if (metric !== "node" && id !== null && !node?.is_outlet)
    reject("冻结工况中缺少排口 " + id);
  const outlets = new Set(
    p.nodes
      .filter((n) => n.is_outlet && (id === null || id === n.node_id))
      .map((n) => n.node_id),
  );
  const boundary =
    metric === "node"
      ? []
      : p.edges.flatMap((e, i) =>
          outlets.has(e.target_node_id) ? [{ ...e, input_index: i }] : [],
        );
  if (metric !== "node" && !boundary.length) reject("边界没有入边");
  const concentration = concentrationUnit(p, component);
  return {
    metric,
    component,
    object_id: id,
    native, ...(cls && {intensive:cls}), unit: native ? native.display + (metric === "load" ? "/h" : "/m³") : metric === "load" ? loadUnit(concentration) : concentration,
    boundary,
    nodeType: node?.node_type,
  };
}
export function metricDefinition(data, sel) {
  const basis = frozenBasis(data, sel.component, sel) || null;
  if (sel.intensive) return {origin:sel.metric==="node" && sel.unit!=="°C" ? "saved" : "derived",
    label:(sel.metric==="node" ? "节点" : sel.metric==="edge" ? "水流边" : "排口流量加权")+(sel.intensive.quantity==="temperature" ? "温度" : "水龄"),
    formula:sel.metric==="node" ? sel.unit==="°C" ? "K − 273.15" : "x" : "Σ(Q × x) / ΣQ",
    basis:null, ...sel.intensive};
  const [origin, label, formula] = {
    node:["saved","节点存储浓度","C"],
    edge:["derived","水流边变换后浓度","aC + b（Q > 0）"],
    effluent:["derived","排口流量加权浓度","Σ[Q × (aC + b)] / ΣQ"],
    load:["derived","排口输送负荷","Σ[Q × (aC + b)]" + (sel.unit === "mol/h" ? "" : " / 1000")],
    transfer:["saved","传质边通量","冻结产物中的传质通量"],
  }[sel.metric];
  if (sel.native) {
    const {kind,reportFactor} = sel.native;
    const raw = {node:"C",edge:"(aC + b)",effluent:"Σ[Q × (aC + b)] / ΣQ",load:"Σ[Q × (aC + b)]",transfer:"冻结传质通量"}[sel.metric];
    return {origin:reportFactor !== 1 ? "derived" : origin,label,formula:raw + (reportFactor !== 1 ? " / " + reportFactor : ""),basis,quantity_kind:kind};
  }
  return {origin, label, formula, basis};
}

function comparableComponent(a, b, component, sa, sb) {
  if (
    a.model.model_family !== b.model.model_family ||
    a.job.job_type !== b.job.job_type ||
    isBsm1(a.job.payload) !== isBsm1(b.job.payload)
  )
    incompatible("模型族不同");
  const ca = a.job.payload.component_schema,
    cb = b.job.payload.component_schema;
  if (ca.component_schema_id !== cb.component_schema_id || (ca.unit !== cb.unit && !(ca.units?.[component] && cb.units?.[component])))
    incompatible("组分计量基准或单位不同");
  if (!cb.components.includes(component)) incompatible("冻结工况中缺少组分 " + component);
  const ia=intensive(ca,component), ib=intensive(cb,component);
  if (ia || ib) {
    if (!ia || !ib || ia.quantity!==ib.quantity || ia.unit!==ib.unit)
      incompatible(component+" 的量类别、物理量或显示单位不同");
    return;
  }
  const ma = frozenMeasure(a.job.payload,component), mb = frozenMeasure(b.job.payload,component);
  if (ma || mb) {
    if (!ma || !mb || ma.kind.key !== mb.kind.key || ma.kind.base_unit !== mb.kind.base_unit ||
        ma.display !== mb.display || ma.reportFactor !== mb.reportFactor)
      incompatible(component + " 的冻结计量种类、基准或报表换算不同");
    return;
  }
  let commonBasis, aliases;
  if (a.job.job_type === "simulation.udm.v1" && !isBsm1(a.job.payload)) {
    commonBasis = frozenBasis(a, component, sa);
    const otherBasis = frozenBasis(b, component, sb);
    if (!commonBasis || !otherBasis) incompatible(component + " 的计量基准不一致或未声明，请分别查看两次运行");
    const mapped = [a,b].flatMap(data=>data.model.editor ? componentFields(data.model.editor).filter(f=>f.basis_key) : []);
    try { aliases=basisAliases(mapped); } catch { incompatible(component+" 的冻结基准映射冲突"); }
    commonBasis=basisKey(commonBasis,aliases);
    if (commonBasis !== basisKey(otherBasis,aliases))
      incompatible(component + " 的计量基准不同（A 为 " + commonBasis + "，B 为 " + otherBasis + "）");
  }
  const unitA = concentrationUnit(a.job.payload, component), unitB = concentrationUnit(b.job.payload, component);
  if (unitA !== unitB && (!commonBasis || !equivalentQuantity(unitA, unitB, commonBasis, aliases)))
    incompatible("所选组分单位不同");
}

export function comparableFrame(a, b, component) {
  comparableComponent(a, b, component);
  const types = new Map(b.job.payload.nodes.map(n => [n.node_id, n.node_type]));
  if (a.job.payload.nodes.some(n => types.has(n.node_id) && types.get(n.node_id) !== n.node_type))
    incompatible("对象类型不同");
}

export function comparable(a, b, sa, sb) {
  if (sa.nodeType !== sb.nodeType) incompatible("对象类型不同");
  comparableComponent(a, b, sa.component, sa, sb);
  const signature = (s) =>
    s.boundary
      .map((e) =>
        JSON.stringify([e.edge_id, e.source_node_id, e.target_node_id]),
      )
      .sort();
  if (JSON.stringify(signature(sa)) !== JSON.stringify(signature(sb)))
    incompatible("边界边或端点集合不同");
}
export function edgePoint(data, sel, e, i) {
  const key = sel.component,
    q = data.series.edge_data[e.edge_id].flow_rate[i],
    source = displayValue(data.job.payload.component_schema,key,data.series.node_data[e.source_node_id][key][i]);
  if (q < 0)
    throw new Fault("ARTIFACT_INVALID", 422, "边界流量为负 " + e.edge_id);
  const { a, b } = e.concentration_transform?.[key] ?? {a:1, b:0},
    c = finite(a * source + b);
  return { q, source, a, b, c, flux: finite(q * c) };
}
export function transformEvidence(edge, index, component) {
  const path = "/payload/edges/" + index;
  return Object.hasOwn(edge.concentration_transform ?? {}, component)
    ? {transform_path:path + "/concentration_transform/" + pointer(component)}
    : {transform_path:path, transform_default:true};
}
export function measure(data, sel, i) {
  const factor = sel.native?.reportFactor ?? 1;
  if (sel.metric === "transfer") return finite(data.series.transfer_data[sel.object_id][sel.component][i] / factor);
  if (sel.metric === "node")
    return finite(displayValue(data.job.payload.component_schema,sel.component,data.series.node_data[sel.object_id][sel.component][i]) / factor);
  let flow = 0,
    flux = 0;
  for (const e of sel.boundary) {
    const x = edgePoint(data, sel, e, i);
    flow = finite(flow + x.q);
    flux = finite(flux + x.flux);
  }
  return sel.metric === "load"
    ? finite(sel.native ? flux / factor : sel.unit === "mol/h" ? flux : 0.001 * flux)
    : flow === 0
      ? null
      : finite(flux / flow / factor);
}
export function evidence(data, sel, i, side) {
  const prefix = { side, index: i, time_h: data.series.timestamps[i] };
  if (sel.metric === "transfer") {
    const [edge] = sel.boundary;
    return [{...prefix, edge_id:edge.edge_id, source_id:edge.source_node_id, target_id:edge.target_node_id,
      ...(sel.native || sel.unit !== "g/h" ? {flux:data.series.transfer_data[sel.object_id][sel.component][i],flux_unit:transferRateUnit(data.job.payload,sel.component)} : {flux_g_h:measure(data,sel,i)}), formula:sel.group.flux_g_h[sel.component],
      flux_path:"/transfer_data/"+pointer(edge.edge_id)+"/"+pointer(sel.component)+"/"+i,
      formula_path:"/payload/formula_transfers/"+sel.groupIndex+"/flux_g_h/"+pointer(sel.component)}];
  }
  const nodePath = (id) =>
    "/node_data/" + pointer(id) + "/" + pointer(sel.component) + "/" + i;
  const concentration = concentrationUnit(data.job.payload, sel.component);
  if (sel.metric === "node")
    return [
      {
        ...prefix,
        node_id: sel.object_id,
        concentration: displayValue(data.job.payload.component_schema,sel.component,data.series.node_data[sel.object_id][sel.component][i]), concentration_unit:concentration,
        ...(sel.intensive && {solver_unit:frozenUnit(data.job.payload,sel.component),conversion:sel.intensive.conversion}),
        concentration_path: nodePath(sel.object_id),
      },
    ];
  return sel.boundary.map((e) => {
    const x = edgePoint(data, sel, e, i);
    return {
      ...prefix,
      edge_id: e.edge_id,
      source_id: e.source_node_id,
      outlet_id: e.target_node_id,
      source_concentration: x.source,
      flow_m3_h: x.q,
      a: x.a,
      b: x.b,
      ...(sel.intensive ? {edge_concentration:x.c,solver_unit:frozenUnit(data.job.payload,sel.component),conversion:sel.intensive.conversion} : sel.native ? {edge_concentration:x.c,load:finite(x.flux / sel.native.reportFactor)} : molarConcentration(concentration)
        ? { edge_concentration: x.c, load_mol_h: x.flux }
        : { edge_concentration_mg_L: x.c, load_kg_h: finite(0.001 * x.flux) }),
      concentration_unit: concentration, ...(!sel.intensive && {load_unit: sel.native ? sel.native.display + "/h" : loadUnit(concentration)}),
      concentration_path: nodePath(e.source_node_id),
      flow_path: "/edge_data/" + pointer(e.edge_id) + "/flow_rate/" + i,
      ...transformEvidence(e, e.input_index, sel.component),
    };
  });
}
export function aligned(a, b, start, end) {
  const at = a.series.timestamps,
    bt = b?.series.timestamps;
  const lo = Math.max(start ?? 0, at[0], bt?.[0] ?? 0),
    hi = Math.min(end ?? Infinity, at.at(-1), bt?.at(-1) ?? Infinity);
  if (lo > hi + tolerance) invalid("时间窗没有保存点");
  const indices = (ts) =>
    ts.flatMap((t, i) =>
      t >= lo - tolerance && t <= hi + tolerance ? [i] : [],
    );
  const aa = indices(at);
  if (!aa.length) invalid("时间窗没有保存点");
  if (!bt) return aa.map((i) => [i]);
  const bb = indices(bt);
  if (aa.length !== bb.length) incompatible("共同时间窗内的保存点数量不同");
  return aa.map((i, k) => {
    const j = bb[k],
      t = at[i],
      u = bt[j];
    if (
      Math.abs(t - u) > tolerance ||
      [bt[j - 1], bt[j + 1]].some((x) => Math.abs(t - x) <= tolerance) ||
      [at[i - 1], at[i + 1]].some((x) => Math.abs(u - x) <= tolerance)
    )
      incompatible("时间网格不能唯一匹配，时间 " + t + " h");
    return [i, j];
  });
}
// These indexes belong to one verified in-memory series. Revalidation of new
// bytes creates a different key. A contiguous overlap needs only two offsets.
const frameRanges = new WeakMap();
const frameMatches = new WeakMap();
export function frameAlignment(a, b) {
  let bySeries = frameMatches.get(a.series);
  if (!bySeries) frameMatches.set(a.series, bySeries = new WeakMap());
  let match = bySeries.get(b.series);
  if (!match) {
    const pairs = aligned(a, b);
    const [[first, other]] = pairs;
    const size = pairs.length;
    match = {
      size,
      get: index => index >= first && index < first + size ? other + index - first : undefined,
      *keys() { for (let index = first; index < first + size; index++) yield index; },
    };
    bySeries.set(b.series, match);
  }
  return match;
}

export function frameRange(runs, component, factor) {
  let lo = Infinity, hi = -Infinity, positive = Infinity;
  for (const {series, job} of runs) {
    let byComponent = frameRanges.get(series);
    if (!byComponent) frameRanges.set(series, byComponent = new Map());
    let range = byComponent.get(component);
    if (!range) {
      range = {lo: Infinity, hi: -Infinity, positive: Infinity};
      for (const {node_id} of job.payload.nodes)
        for (const raw of series.node_data[node_id]?.[component] ?? []) {
          const v=displayValue(job.payload.component_schema,component,raw);
          if (!Number.isFinite(v)) continue;
          range.lo = Math.min(range.lo, v);
          range.hi = Math.max(range.hi, v);
          if (v > 0) range.positive = Math.min(range.positive, v);
        }
      byComponent.set(component, range);
    }
    lo = Math.min(lo, range.lo);
    hi = Math.max(hi, range.hi);
    positive = Math.min(positive, range.positive);
  }
  return Number.isFinite(lo) ? {lo:lo/factor, hi:hi/factor, positive_lo:Number.isFinite(positive) ? positive/factor : null} : null;
}
export function measuredRow(a, b, sa, sb, [i, j]) {
  const va = measure(a, sa, i);
  const row = { index: i, time_h: a.series.timestamps[i], a: va };
  if (va === null) row.a_reason = "ZERO_FLOW";
  if (b) {
    const vb = measure(b, sb, j),
      delta = va === null || vb === null ? null : finite(vb - va);
    Object.assign(row, {
      b_index: j,
      b_time_h: b.series.timestamps[j],
      b: vb,
      delta,
      percent: sa.unit==="°C" || delta === null || va === 0 ? null : finite((delta / va) * 100),
    });
    if (vb === null) row.b_reason = "ZERO_FLOW";
    if (row.percent === null)
      row.percent_reason = sa.unit==="°C" ? "AFFINE_UNIT" : delta === null ? "UNDEFINED_VALUE" : "ZERO_BASELINE";
  }
  return row;
}
// Compare the engineering inputs by stable IDs, independent of array ordering and run bookkeeping.
function fields(job) {
  const out = new Map(),
    p = job.payload;
  function leaves(v, loc) {
    if (v !== null && typeof v === "object") {
      for (const [k, value] of Object.entries(v))
        leaves(value, loc + "/" + pointer(k));
    } else out.set(loc, v);
  }
  leaves(p.parameters, "/parameters");
  for (const {edges, ...group} of p.formula_transfers ?? []) {
    const loc = "/formula_transfers/" + pointer(group.group_id);
    leaves(group,loc);
    for (const e of edges) leaves(e,loc + "/edges/" + pointer(e.edge_id));
  }
  leaves(p.runtime_options, "/runtime_options");
  leaves(p.component_schema.unit, "/component_schema/unit");
  if (p.component_schema.quantity_classes) leaves(p.component_schema.quantity_classes,"/component_schema/quantity_classes");
  leaves(
    p.component_schema.component_schema_id,
    "/component_schema/component_schema_id",
  );
  for (const c of p.component_schema.components)
    leaves(true, "/components/" + pointer(c));
  for (const n of p.nodes) leaves(n, "/nodes/" + pointer(n.node_id));
  for (const e of p.edges) leaves(e, "/edges/" + pointer(e.edge_id));
  return out;
}
export function inputDiff(a, b) {
  const x = fields(a.job),
    y = fields(b.job);
  return [...new Set([...x.keys(), ...y.keys()])].sort().flatMap((field) =>
    x.has(field) === y.has(field) && x.get(field) === y.get(field)
      ? []
      : [
          {
            field,
            ...(x.has(field) ? { a: x.get(field) } : {}),
            ...(y.has(field) ? { b: y.get(field) } : {}),
          },
        ],
  );
}
