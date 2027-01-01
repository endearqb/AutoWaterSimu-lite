import {basisAliases, parameterRuntimeUnit} from "../shared/udm-units.js";
import { intensive, displayValue } from "../shared/intensive.js";
import { aggregate, validateAggregate } from "./result-aggregate.js";
import { engineeringPoint, engineeringFields } from "./result-engineering.js";
import { authoredWeatherComparison } from "./weather-assessment.js";
import { authoredComparison } from "./bsm1-steady-evaluation.js";
import { createHmac } from "node:crypto";
import { weatherOf } from "../shared/bsm1-weather.js";
import { weatherComparison } from "./bsm1-weather.js";
import { bsm1Comparison, isBsm1 } from "./bsm1.js";
import { Fault, digest } from "./projects.js";
import { uuid } from "./run-files.js";
import { sankeyRows } from "./result-sankey.js";
import { loadComparisons, multiResult, source as multiSource, validateMulti } from "./result-multi.js";
import {
  invalid,
  selection,
  metricDefinition,
  comparable,
  comparableFrame,
  aligned,
  frameRange,
  frameAlignment,
  measure,
  measuredRow,
  evidence,
  inputDiff,
  catalogRows,
  concentrationUnit,
  frozenMeasure,
  transferRateUnit,
} from "./result-metrics.js";
export const queryFields = [
  ...engineeringFields,
  "statistics","threshold","p","indices","components",
  "mode",
  "run_id",
  "compare_run_id",
  "compare_run_ids",
  "component",
  "metric",
  "object_id",
  "from_h",
  "to_h",
  "time_h",
  "index",
  "anchor_index",
  "limit",
  "cursor",
  "expected_hash",
  "compare_hash",
  "compare_hashes",
  "composite",
];
export const rowLimit = 500,
  byteLimit = 32768;
export const indexedFields = {
  indices: { type:"array", items:{type:"integer",minimum:0}, minItems:1, maxItems:2048, uniqueItems:true },
  components: { type:"array", items:{type:"string",minLength:1}, minItems:1, maxItems:128, uniqueItems:true },
};

function validateIndexed(q) {
  if (q.indices === undefined && q.components === undefined) return;
  if (q.mode !== "rows" || q.metric !== "node" || !q.object_id ||
      ["component","from_h","to_h","anchor_index","compare_run_id","compare_run_ids"].some(k => q[k] !== undefined))
    invalid("indices 和 components 仅用于单场 rows 的指定节点，不与单组分、时间窗、定位或对照同用");
  for (const [field, spec] of Object.entries(indexedFields)) {
    const values = q[field];
    if (!Array.isArray(values) || !values.length || values.length > spec.maxItems ||
        new Set(values).size !== values.length)
      invalid(field + " 需要 1–" + spec.maxItems + " 项且不能重复");
  }
  for (const i of q.indices) if (!Number.isSafeInteger(i) || i < 0) invalid("indices 需为非负整数");
  for (const key of q.components) if (typeof key !== "string" || !key) invalid("components 需为非空组分名");
}
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
function source(d) {
  return {
    run_id: d.record.run_id,
    job_id: d.job.job_id,
    model_id: d.record.model_id,
    revision: d.record.source_revision,
    ...(d.job.job_type === "simulation.udm.v1" ? { model_family: d.job.payload.metadata?.benchmark ?? "udm" } : {}),
    ...(d.record.evaluation && {steady_evaluation:!!d.record.evaluation.roles}),
    ...(d.weatherReference && {weather_evaluation:d.weatherReference.weather}),
    ...(d.replay && {transport_audit:true}),
    artifact_id: d.artifact.artifact_id,
    sha256: d.artifact.checksum,
    object_key: d.artifact.object_key,
    job_sha256: d.record.job_sha256,
    model_sha256: d.record.model_sha256,
  };
}
function page(rows, base, q, key, secret, project) {
  const token = (pos) =>
    pos +
    "." +
    createHmac("sha256", secret)
      .update(key + "|" + pos)
      .digest("hex");
  let start = 0;
  if (q.anchor_index !== undefined) {
    start = rows.findIndex((r) => r.index === q.anchor_index);
    if (start < 0) invalid("定位行不在窗口内");
  }
  if (q.cursor !== undefined) {
    if (
      typeof q.cursor !== "string" ||
      !/^\d{1,8}\.[a-f0-9]{64}$/.test(q.cursor)
    )
      invalid("无效游标");
    start = Number(q.cursor.split(".")[0]);
    if (start >= rows.length || q.cursor !== token(start))
      throw new Fault(
        "INVALID_CURSOR",
        409,
        "游标与当前运行、产物或查询不匹配",
      );
  }
  let high = Math.min(q.limit ?? (q.mode === "rows" ? 50 : rowLimit), rows.length - start);
  // Project only the requested page, once, even when the byte limit forces a smaller page.
  const selected = project && rows.slice(start, start + high).map(project);
  const pack = (count) => {
    const next = start + count,
      more = next < rows.length;
    return {
      ...base,
      rows: selected ? selected.slice(0, count) : rows.slice(start, next),
      page_start: start,
      returned_rows: count,
      total_rows: rows.length,
      truncated: more,
      next_cursor: more ? token(next) : null,
    };
  };
  const result = pack(high);
  if (bytes(result) <= byteLimit) return result;
  let low = 0;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(pack(mid)) <= byteLimit) low = mid;
    else high = mid - 1;
  }
  if (!low) throw new Fault("ROW_TOO_LARGE", 422, "单条记录超过 32 KiB");
  return pack(low);
}
function validate(q) {
  if (Object.keys(q).some((k) => !queryFields.includes(k)))
    invalid("未知查询字段");
  if (
    typeof q.run_id !== "string" ||
    !uuid.test(q.run_id) ||
    (q.compare_run_id !== undefined &&
      (typeof q.compare_run_id !== "string" || !uuid.test(q.compare_run_id)))
  )
    invalid("需要有效的运行 ID");
  for (const k of ["from_h", "to_h", "time_h"])
    if (q[k] !== undefined && (!Number.isFinite(q[k]) || q[k] < 0)) invalid(k);
  if (q.from_h > q.to_h) invalid("时间窗起点晚于终点");
  validateMulti(q, uuid);
  validateAggregate(q);
  validateIndexed(q);
  if (
    q.anchor_index !== undefined &&
    (!["rows", "bsm1_weather", "bsm1_dry"].includes(q.mode) ||
      !Number.isSafeInteger(q.anchor_index) ||
      q.anchor_index < 0)
  )
    invalid("anchor_index");
  if (q.index !== undefined && (!Number.isSafeInteger(q.index) || q.index < 0))
    invalid("index 需为非负整数");
  if (
    q.limit !== undefined &&
    (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > rowLimit)
  )
    invalid("limit 范围为 1–500");
  if (q.object_id !== undefined && typeof q.object_id !== "string")
    invalid("object_id");
  if (q.compare_hash !== undefined && !q.compare_run_id)
    invalid("compare_hash 需要 compare_run_id");
  if (
    ![
      "udm",
      "bsm1",
      "transport",
      "engineering",
      "bsm1_dry",
      "bsm1_weather",
      "catalog",
      "summary",
      "aggregate",
      "rows",
      "curve",
      "point",
      "evidence",
      "inputs",
      "frame",
      "state",
      "sankey",
    ].includes(q.mode)
  )
    invalid("未知查询模式");
  if (q.composite !== undefined && (q.mode !== "sankey" || typeof q.composite !== "string")) invalid("composite 填合成量 ID，仅用于 sankey");
  if (q.mode !== "engineering" && engineeringFields.some(k => q[k] !== undefined)) invalid("工程换算参数仅用于 engineering");
  if (q.mode === "frame") {
    if ((q.index === undefined) === (q.time_h === undefined))
      invalid("指定 index 或 time_h 中的一项");
    if (q.metric !== undefined || q.object_id !== undefined || q.from_h !== undefined || q.to_h !== undefined)
      invalid("frame 只按组分和保存点查询");
  } else if (q.mode === "state") {
    if (q.index !== undefined && q.time_h !== undefined) invalid("指定 index 或 time_h 中的一项，都不填读末点");
    if (q.metric !== undefined || q.component !== undefined || q.from_h !== undefined || q.to_h !== undefined ||
      q.compare_run_id !== undefined)
      invalid("state 只按保存点和可选节点（object_id）查询单场运行");
  } else if (["point", "evidence", "engineering", "sankey"].includes(q.mode)) {
    if ((q.index === undefined) === (q.time_h === undefined))
      invalid("指定 index 或 time_h 中的一项");
  } else if (q.index !== undefined || q.time_h !== undefined)
    invalid("指定保存点时使用 point 或 evidence");
}
function pointIndex(matches, ts, q) {
  const found = matches.filter(([i]) =>
    q.index !== undefined ? i === q.index : Math.abs(ts[i] - q.time_h) <= 1e-6,
  );
  if (found.length !== 1)
    throw new Fault(
      "POINT_NOT_FOUND",
      422,
      "所选窗口中没有唯一匹配的原始保存点",
    );
  return found[0];
}
// Every node, hydraulic edge and transfer edge at one saved point, for drawing results on the
// canvas. time_h picks the nearest saved point; B is matched through the aligned time grid.
function frame(a, b, q, base, respond) {
  const p = a.job.payload,
    component = q.component ?? p.component_schema.components[0];
  if (!p.component_schema.components.includes(component)) invalid("冻结工况中缺少组分 " + component);
  if (b) comparableFrame(a, b, component);
  const native = frozenMeasure(p,component), factor = native?.reportFactor ?? 1;
  const ts = a.series.timestamps;
  let i = q.index;
  if (i === undefined) {
    i = 0;
    for (let k = 1; k < ts.length; k++) if (Math.abs(ts[k] - q.time_h) < Math.abs(ts[i] - q.time_h)) i = k;
  }
  if (i >= ts.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  let j;
  if (b) {
    j = frameAlignment(a, b).get(i);
    if (j === undefined) throw new Fault("POINT_NOT_FOUND", 422, "对照工况没有与此保存点对齐的时刻");
  }
  // Fixed per component over the whole run, so readings stay comparable while scrubbing.
  const pick = (values, k, scale = 1) => (values && Number.isFinite(values[k]) ? values[k] / scale : null);
  const both = (get, scale = 1) => ({ a: pick(get(a), i, scale), ...(b ? { b: pick(get(b), j, scale) } : {}) });
  // An outlet keeps no state of its own; it reads like the effluent metric, the flow-weighted
  // concentration of what enters it, so the canvas and the outlet's curve agree.
  const outletAt = (d, id, k) => {
    const sel = selection(d, { metric: "effluent", object_id: id, component });
    const v = measure(d, sel, k);
    return Number.isFinite(v) ? v : null;
  };
  const nodeAt = (d,id,k) => displayValue(d.job.payload.component_schema,component,pick(d.series.node_data[id]?.[component],k,factor));
  const read = (n) =>
    n.is_outlet && p.edges.some((e) => e.target_node_id === n.node_id)
      ? { a: outletAt(a, n.node_id, i), ...(b ? { b: outletAt(b, n.node_id, j) } : {}) }
      : {a:nodeAt(a,n.node_id,i),...(b && {b:nodeAt(b,n.node_id,j)})};
  const rows = [
    ...p.nodes.map((n) => ({ kind: "node", id: n.node_id, ...read(n) })),
    ...p.edges.map((e) => ({ kind: "edge", id: e.edge_id, ...both((d) => d.series.edge_data[e.edge_id]?.flow_rate) })),
    ...(p.formula_transfers ?? []).flatMap((g) =>
      Object.hasOwn(g.flux_g_h, component)
        ? g.edges.map((e) => ({ kind: "transfer", id: e.edge_id, ...both((d) => d.series.transfer_data?.[e.edge_id]?.[component],factor) }))
        : [],
    ),
  ];
  base.frame = {
    index: i,
    ...(b ? { b_index: j } : {}),
    time_h: ts[i],
    count: ts.length,
    start_h: ts[0],
    end_h: ts.at(-1),
    component,
    ...(native && {quantity_kind:native.kind}),
    ...(intensive(p.component_schema,component) && {quantity_class:"intensive"}),
    unit: native ? native.display + "/m³" : concentrationUnit(p, component),
    flow_unit: "m³/h",
    transfer_unit: native ? native.display + "/h" : transferRateUnit(p,component),
    range: frameRange(b ? [a, b] : [a], component, factor),
  };
  return respond(rows);
}
// Every component of every node at one saved point (the last when neither index nor time_h is given), in the
// units of point and frame: the full state a segment hands on, read in one call instead of one per component.
function state(a, q, base, respond) {
  const p = a.job.payload, ts = a.series.timestamps, components = p.component_schema.components;
  let i = q.index ?? ts.length - 1;
  if (q.time_h !== undefined) {
    i = 0;
    for (let k = 1; k < ts.length; k++) if (Math.abs(ts[k] - q.time_h) < Math.abs(ts[i] - q.time_h)) i = k;
  }
  if (i >= ts.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  const nodes = p.nodes.filter((n) => q.object_id === undefined || n.node_id === q.object_id);
  if (!nodes.length) invalid("冻结工况中缺少节点 " + q.object_id);
  const units = {};
  const rows = nodes.map((n) => {
    // An outlet keeps no state of its own; it reads the flow-weighted inflow, like frame and the effluent metric.
    const outlet = n.is_outlet && p.edges.some((e) => e.target_node_id === n.node_id);
    const values = {};
    for (const component of components) {
      const sel = selection(a, { metric: outlet ? "effluent" : "node", object_id: n.node_id, component });
      units[component] ??= sel.unit;
      values[component] = measure(a, sel, i);
    }
    return { node_id: n.node_id, role: n.is_inlet ? "inlet" : n.is_outlet ? "outlet" : "internal",
      ...(n.is_outlet ? {} : { volume: a.series.node_data[n.node_id].volume[i] }), values };
  });
  base.selection = { index: i, time_h: ts[i], count: ts.length, components, units, volume_unit: "m³" };
  return respond(rows);
}
export function readResult(runs, entry, args) {
  const q = { ...args, mode: args.mode ?? "summary" };
  validate(q);
  if (q.compare_run_id === q.run_id || q.compare_run_ids?.includes(q.run_id))
    throw new Fault("NOT_COMPARABLE", 422, "请选择两个不同的运行");
  const load = (id, hash) => {
    const d = runs.result(entry, id, true);
    if (hash !== undefined && hash !== d.artifact.checksum)
      throw new Fault("STALE_REFERENCE", 409, "引用的产物摘要与当前运行不同");
    return d;
  };
  const a = load(q.run_id, q.expected_hash),
    list = q.compare_run_ids ? loadComparisons(q, load) : null,
    b = q.compare_run_id ? load(q.compare_run_id, q.compare_hash) : null;
  const sources = [source(a), ...(b ? [source(b)] : []), ...(list ?? []).map((c) => multiSource(c, source))];
  const base = { ok: true, mode: q.mode, sources };
  const key = digest(
    JSON.stringify([
      sources,
      queryFields
        // Preserve the cursor identity of existing queries without an indexed selection.
        .filter((k) => !["cursor", "limit"].includes(k) && (q.indices || !Object.hasOwn(indexedFields,k)))
        .map((k) => q[k] ?? null),
    ]),
  );
  const respond = (rows) => page(rows, base, q, key, entry.capabilityHash);
  if (q.indices) {
    const ts = a.series.timestamps;
    if (q.indices.some(i => i >= ts.length))
      throw new Fault("POINT_NOT_FOUND", 422, "indices 含超出此运行时间轴的保存点");
    const columns = q.components.map(component => selection(a, {metric:q.metric,object_id:q.object_id,component}));
    base.selection = {metric:q.metric,object_id:q.object_id,components:q.components,
      units:Object.fromEntries(columns.map(c => [c.component,c.unit])),count:ts.length};
    return page(q.indices,base,q,key,entry.capabilityHash,index => ({
      index, time_h:ts[index], values:Object.fromEntries(columns.map(c => [c.component,measure(a,c,index)])),
    }));
  }
  if (q.mode === "aggregate") {
    const result = aggregate(a, q);
    base.selection = result.selection;
    return respond(result.rows);
  }
  if (q.mode === "engineering") {
    if (b || list || q.from_h !== undefined || q.to_h !== undefined) invalid("工程读数按单次运行的一个保存点计算");
    const [index] = pointIndex(aligned(a, null), a.series.timestamps, q);
    return engineeringPoint(a, q, index, runs.projects, (summary, rows) => {
      base.selection = summary;
      return respond(rows);
    });
  }
  if (q.mode === "sankey")
    return sankeyRows(runs, entry, a, list ?? (b ? [{ run_id: q.compare_run_id, data: b }] : []), q, base, respond);
  if (list) return multiResult(a, list, q, base, respond);
  if (q.mode === "bsm1_dry" || q.mode === "bsm1_weather") {
    const weather = a.weatherReference?.weather ?? weatherOf(a.job.payload.metadata?.benchmark);
    if (b || !weather || (q.mode === "bsm1_dry" && weather !== "dry")) invalid("请选择对应的单个 BSM1 天气工况");
    const { rows, benchmark } = a.weatherReference ? authoredWeatherComparison(a) : weatherComparison(a);
    return page(rows, { ...base, benchmark }, q, key, entry.capabilityHash);
  }
  if (q.mode === "transport") {
    if (b || !a.replay) invalid("此运行没有独立输运重放记录");
    return page([a.replay],base,q,key,entry.capabilityHash);
  }
  if (q.mode === "bsm1") {
    if (b) invalid("请选择单个稳态运行");
    const legacy=a.job.payload.metadata?.benchmark === "bsm1_open_steady";
    if (!legacy && !a.record.evaluation?.roles) invalid(a.record.evaluation?.issues?.join(" · ") ?? "请选择一个五池稳态运行");
    const {rows,benchmark}=legacy ? bsm1Comparison(a) : authoredComparison(a);
    return page(rows, { ...base, benchmark }, q, key, entry.capabilityHash);
  }
  if (q.mode === "udm") {
    if (b) invalid("查看单个工况的冻结 UDM 模型时只提供 run_id");
    const reactors = a.job.payload.nodes.filter(n => n.node_type === "udm" &&
      (q.object_id === undefined || n.node_id === q.object_id));
    if (!reactors.length) invalid("该工况缺少指定的 UDM 反应池");
    const kinds = a.job.payload.component_schema.quantity_kinds;
    const aliases = kinds && basisAliases([],kinds);
    return respond(reactors.flatMap(n => {
      if (isBsm1(a.job.payload)) {
        return [
          {field:"模型", value:"BSM1 ASM1", hash:a.job.payload.metadata.case_sha256},
          ...n.udm_definitions.map(v => ({field:"中间变量", ...v})),
          ...n.udm_processes.map(v => ({field:"过程", ...v})),
          ...Object.entries(n.udm_parameter_values).map(([name, runtime_value]) => ({field:"参数", name, runtime_value})),
        ].map(row => ({...row, node_id:n.node_id}));
      }
      const rows = [
        {
          field: "模型",
          value: n.udm_model_snapshot.name,
          version: n.udm_model_version,
          hash: n.udm_model_hash,
          ...(n.udm_model_snapshot.meta?.time_conversion && {time_conversion:n.udm_model_snapshot.meta.time_conversion}),
          node_id: n.node_id,
        },
      ];
      for (const d of n.udm_model_snapshot.meta?.definitions ?? []) rows.push({field:"中间变量", ...d});
      for (const p of n.udm_processes)
        rows.push({
          field: "过程",
          name: p.name,
          rate_expr: p.rate_expr,
          ...(p.stoich_expr ? {stoich_expr:p.stoich_expr, rate_unit:p.rate_unit} : {stoich:p.stoich}),
        });
      const ws = a.model.udm_workspace,
        binding = ws.bindings[n.node_id];
      const version = ws.versions.find(
        (v) => v.model_id === binding.model_id && v.version === binding.version,
      );
      for (const p of version.definition.parameters)
        rows.push({
          field: "参数",
          name: p.name,
          unit: p.unit,
          source: p.source,
          default_value: p.default_value,
          override: binding.parameter_overrides[p.name] ?? null,
          runtime_value: n.udm_parameter_values[p.name],
          ...(aliases && {runtime_unit:parameterRuntimeUnit(p.unit,version.definition.time_conversion,aliases)}),
        });
      for (const v of n.udm_variable_bindings) rows.push({ field: "绑定", ...v });
      return rows.map(row => ({...row, node_id: n.node_id}));
    }));
  }
  if (q.mode === "catalog") return respond(catalogRows(a));
  if (q.mode === "frame") return frame(a, b, q, base, respond);
  if (q.mode === "state") return state(a, q, base, respond);
  if (q.mode === "inputs") {
    if (!b) invalid("输入差异需要第二个工况");
    return respond(inputDiff(a, b));
  }
  const sa = selection(a, q),
    sb = b
      ? selection(
          b,
          { ...q, component: sa.component, object_id: q.object_id ?? sa.object_id },
          true,
        )
      : null;
  if (b) comparable(a, b, sa, sb);
  base.selection = { ...metricDefinition(a, sa),
    metric: sa.metric,
    component: sa.component,
    object_id: sa.object_id,
    unit: sa.unit,
    from_h: q.from_h ?? null,
    to_h: q.to_h ?? null,
  };
  const matches = aligned(a, b, q.from_h, q.to_h),
    row = (pair) => measuredRow(a, b, sa, sb, pair);
  base.window_points = matches.length;
  if (q.mode === "point" || q.mode === "evidence") {
    const pair = pointIndex(matches, a.series.timestamps, q),
      value = row(pair);
    if (q.mode === "point") return respond([value]);
    base.point = value;
    return respond([
      ...evidence(a, sa, pair[0], "A"),
      ...(b ? evidence(b, sb, pair[1], "B") : []),
    ]);
  }
  if (q.mode === "rows") return respond(matches.map(row));
  if (q.mode === "curve") {
    const count = Math.min(120, matches.length);
    let last = -1;
    const dots = Array.from({ length: count }, (_, i) => {
      const at =
        count === 1 ? 0 : Math.round((i * (matches.length - 1)) / (count - 1));
      const point = row(matches[at]);
      for (let j = last + 1; j < at; j++) {
        if (measure(a, sa, matches[j][0]) === null) point.a_gap_before = true;
        if (b && measure(b, sb, matches[j][1]) === null)
          point.b_gap_before = true;
      }
      last = at;
      return point;
    });
    return respond(dots);
  }
  const rows = [{ ...row(matches.at(-1)), stat: "final" }];
  for (const side of b ? ["a", "b"] : ["a"]) {
    let peak = null;
    for (const pair of matches) {
      const n =
        side === "a" ? measure(a, sa, pair[0]) : measure(b, sb, pair[1]);
      if (n !== null && (peak === null || n > peak.value))
        peak = { pair, value: n };
    }
    if (peak) rows.push({ ...row(peak.pair), stat: "peak_" + side });
  }
  return respond(rows);
}
