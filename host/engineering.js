import fs from "node:fs";
import {gunzipSync} from "node:zlib";
import {digest, Fault} from "./projects.js";
import {concentrationUnit, frozenMeasure, edgePoint, pointer} from "./result-metrics.js";
import { materialSelection } from "./frozen-units.js";
import {molarConcentration} from "../shared/udm-units.js";
import {uuid} from "./run-files.js";
import manifest from "../shared/weather/manifest.json" with {type:"json"};

function savedPoint(runs, entry, run_id, index) {
  if (typeof run_id !== "string" || !uuid.test(run_id) || !Number.isSafeInteger(index) || index < 0)
    throw new Fault("INVALID_QUERY", 422, "请选择运行和有效的保存点编号");
  const data = runs.result(entry, run_id);
  const {series} = data;
  if (index >= series.timestamps.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  return data;
}

export function waterPoint(runs, entry, {run_id, index}) {
  const {series, job, model, artifact} = savedPoint(runs,entry,run_id,index);
  const names = new Map(model.editor.nodes.map(n => [n.id, n.data?.label || n.id]));
  return {
    graph:job.payload.process_graph_id, run_id, index, time_h:series.timestamps[index], count:series.timestamps.length,
    sha256:artifact.checksum, object_key:artifact.object_key, unit:"m³/h",
    nodes:job.payload.nodes.map(n => ({id:n.node_id, label:names.get(n.node_id),
      inlet:n.is_inlet, outlet:n.is_outlet})),
    edges:job.payload.edges.map(e => ({
      id:e.edge_id, from:e.source_node_id, to:e.target_node_id,
      q:series.edge_data[e.edge_id].flow_rate[index],
      path:"/edge_data/"+e.edge_id.replaceAll("~","~0").replaceAll("/","~1")+"/flow_rate/"+index,
    })),
  };
}

// Integrals use the original saved time grid; both the rate and its raw operands remain inspectable.
export function massPoint(runs, entry, {run_id,index,component}) {
  const data = savedPoint(runs,entry,run_id,index);
  const {series,job,model,artifact} = data, payload = job.payload;
  const components = materialSelection(payload,component);
  const key = component === undefined ? components[0] : component;
  if (!components.includes(key)) throw new Fault("INVALID_QUERY",422,"冻结输入中没有该组分");
  const unit = concentrationUnit(payload, key);
  const native = frozenMeasure(payload,key), factor = native?.reportFactor ?? 1;
  const amountUnit = native?.display ?? (molarConcentration(unit) ? "mol" : "g");
  const labels = new Map(model.editor.nodes.map(n => [n.id,n.data.label ?? n.id]));
  const inside = new Set(payload.nodes.filter(n => !n.is_inlet && !n.is_outlet).map(n => n.node_id));
  const nodes = [...inside].map(id => {
    const v = series.node_data[id], row = v[key];
    const initial = row[0]*v.volume[0]/factor, inventory = row[index]*v.volume[index]/factor;
    return {id,label:labels.get(id),concentration:row[index],volume:v.volume[index],initial,inventory,
      ...(!native && amountUnit === "g" ? {initial_g:initial,mass_g:inventory} : {}),path:"/node_data/"+pointer(id)+"/"+pointer(key)+"/"+index};
  });
  const edges = [];
  function add(e,kind,rate,paths) {
    let prev = rate(0), integral = 0;
    for (let i=1;i<=index;i++) {
      const next = rate(i);
      integral += (series.timestamps[i]-series.timestamps[i-1])*(prev+next)/2;
      prev = next;
    }
    if (!Number.isFinite(prev) || !Number.isFinite(integral)) throw new Fault("ARTIFACT_INVALID",422,"非有限质量通量");
    edges.push({id:e.edge_id,from:e.source_node_id,to:e.target_node_id,kind,rate:prev/factor,cumulative:integral/factor,paths,
      ...(!native && amountUnit === "g" ? {g_h:prev,cumulative_g:integral} : {})});
  }
  for (const [j,e] of payload.edges.entries()) {
    add(e,"水力",i=>edgePoint(data,{component:key},e,i).flux,[
      "/edge_data/"+pointer(e.edge_id)+"/flow_rate/"+index,
      "/node_data/"+pointer(e.source_node_id)+"/"+pointer(key)+"/"+index,
      "job.json /payload/edges/"+j+"/concentration_transform/"+pointer(key)]);
  }
  for (const [j,g] of (payload.formula_transfers ?? []).entries()) {
    if (!Object.hasOwn(g.flux_g_h,key)) continue;
    for (const e of g.edges) add(e,g.boundary_exchange ? "边界传质" : "传质",
      i=>series.transfer_data[e.edge_id][key][i],["/transfer_data/"+pointer(e.edge_id)+"/"+pointer(key)+"/"+index,
        "job.json /payload/formula_transfers/"+j+"/flux_g_h/"+pointer(key)]);
  }
  const total = fn=>nodes.reduce((s,n)=>s+fn(n),0);
  const external = (side)=>edges.reduce((s,e)=>s+(inside.has(e[side])?0:e.cumulative),0);
  const initial=total(n=>n.initial), mass=total(n=>n.inventory), input=external("from"),output=external("to");
  return {run_id,index,count:series.timestamps.length,time_h:series.timestamps[index],sha256:artifact.checksum,
    object_key:artifact.object_key,component:key,components,concentration_unit:unit,amount_unit:amountUnit, ...(native && {quantity_kind:native.kind}),
    nodes,edges,initial,mass,input,output,residual:mass-initial-input+output};
}

const invalid = detail => { throw new Fault("REFERENCE_INVALID", 422, detail); };
const finiteOrMissing = v => v === null || (Number.isFinite(v) && v >= 0);
const weatherKeys = ["dry","rain","strm"];

export function checkWeather(data, key, mode) {
  if (data.weather !== key || data.mode !== mode || data.nh_unit !== "mg N/L" || data.tss_unit !== "mg/L")
    invalid("天气、模式或单位与参考合同不一致，请重新安装匹配的参考包");
  if (data.hours?.length !== 1345 || !data.hours.every((h,i) => h === i/4))
    invalid("14 天时间轴缺行、重复或乱序，应每 15 分钟一行并包含末点");
  for (const values of [data.effluent_nh, data.outflow_m3_d]) {
    if (!Array.isArray(values) || values.length !== data.hours.length || !values.every(finiteOrMissing))
      invalid("出水氨氮或流量列缺行、含负值或单位无效");
  }
  if (key === "strm" && (data.layer_tss?.length !== data.hours.length ||
      !data.layer_tss.every(row => Array.isArray(row) && row.length === 10 && row.every(finiteOrMissing))))
    invalid("暴雨 TSS 缺少时刻或物理层，须核对十层原始序列");
}

function reference(key, mode) {
  const file = key+"-"+mode+".json.gz";
  try {
    const bytes = fs.readFileSync(new URL("../shared/weather/"+file,import.meta.url));
    if (digest(bytes) !== manifest.files[file]) invalid("参考包摘要不匹配");
    const data = JSON.parse(gunzipSync(bytes,{maxOutputLength:2*1024*1024}));
    checkWeather(data,key,mode);
    return data;
  } catch (e) {
    if (e instanceof Fault) throw e;
    invalid("天气参考文件无法读取，请重新安装插件包");
  }
}

export function distribution(data) {
  const rows = [];
  for (const [index,h] of data.hours.entries()) {
    if (h >= 168 && h < 336) rows.push({index, h, nh:data.effluent_nh[index], q:data.outflow_m3_d[index]});
  }
  const sorted = rows.map(r => r.nh).filter(v => v !== null).sort((a,b) => a-b);
  const quantile = p => {
    const i = (sorted.length-1)*p, lo = Math.floor(i);
    return sorted[lo] + (sorted[Math.ceil(i)]-sorted[lo])*(i-lo);
  };
  const complete = sorted.length === 672;
  const sumQ = rows.reduce((sum,r) => sum+(r.q ?? 0),0);
  return {rows, count:sorted.length, five:complete ? [0,.25,.5,.75,1].map(quantile) : null,
    weighted:complete && rows.every(r => r.q !== null) && sumQ > 0
      ? rows.reduce((sum,r) => sum+r.q*r.nh,0)/sumQ : null};
}

export function weatherCharts({mode, chart}) {
  if (!["layer","ratio"].includes(mode) || !["heat","ammonia"].includes(chart))
    throw new Fault("INVALID_QUERY",422,"请选择有效的天气模式和工程图");
  const cases = (chart === "heat" ? ["strm"] : weatherKeys).map(key => {
    const {hours, effluent_nh, outflow_m3_d, layer_tss, ...source} = reference(key,mode);
    return chart === "heat" ? {source, hours, layers:layer_tss} :
      {source, ...distribution({hours, effluent_nh, outflow_m3_d})};
  });
  return {mode, chart, cases, report:manifest.source};
}
