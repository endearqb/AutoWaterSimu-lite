import { Fault } from "../shared/fault.js";
import { loadUnit, molarConcentration } from "../shared/udm-units.js";
import { aggregate } from "./result-aggregate.js";
import { engineeringPoint } from "./result-engineering.js";
import { finite, frozenBasis, invalid, measure, selection, tolerance } from "./result-metrics.js";

const stats=new Set(["mean","total_load","exceedance","quantile"]);

// Index directly on the known grid in preflight. Once solved, use actual saved
// timestamps including their two neighbours, never the nearest chart sample.
function point(data,index,h) {
  const p=data.job.payload.parameters, ts=data.series?.timestamps;
  const size=ts?.length??p.hours*p.steps_per_hour+1;
  const time=i=>ts?ts[i]:i/p.steps_per_hour;
  if (h!==undefined) {
    let lo=0,hi=size;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (time(mid)<h-tolerance) lo=mid+1;
      else hi=mid;
    }
    if (lo>=size || Math.abs(time(lo)-h)>tolerance || (lo+1<size && Math.abs(time(lo+1)-h)<=tolerance))
      throw new Fault("POINT_NOT_FOUND",422,"指定时刻未唯一匹配保存点",{time_h:h});
    index=lo;
  }
  index??=size-1;
  if (!Number.isSafeInteger(index) || index<0 || index>=size)
    throw new Fault("POINT_NOT_FOUND",422,"保存点超出范围",{index});
  return {index,time_h:time(index)};
}

function column(data,m) {
  const p=data.job.payload, isInventory=m.metric==="inventory";
  const sel=selection(data,isInventory?{...m,metric:"node"}:m);
  const basis=frozenBasis(data,m.component,sel)??null;
  let unit=sel.unit;
  if (isInventory) {
    if (sel.intensive || ["input","output"].includes(sel.nodeType)) invalid("库存需要可累加组分和内部节点");
    unit=sel.native?.display ?? (molarConcentration(unit)?"mol":"g");
  }
  if (m.op==="total_load") {
    if (sel.intensive) invalid("强度量不参与累计负荷");
    unit=sel.native?.display ?? loadUnit(unit).replace(/\/h$/,"");
  }
  const meta={...m,unit,basis};
  if (m.op==="exceedance") Object.assign(meta,{unit:"h",threshold_unit:unit,values:["duration_h","count"]});
  if (m.op==="delta") {
    const a=point(data,undefined,m.from_h), b=point(data,undefined,m.to_h);
    if (a.index>=b.index) invalid("差值端点须为不同的保存点");
    Object.assign(meta,{indices:[a.index,b.index],from_h:a.time_h,to_h:b.time_h});
  } else if (m.op==="point" || m.op==="final") Object.assign(meta,point(data,m.index,m.time_h));
  else if (m.to_h>p.parameters.hours) invalid("时间窗超出工况时长");
  return {meta,sel};
}

function selections(data,args) {
  if (args.view!=="state") return args.metrics.map(m=>column(data,m));
  const p=data.job.payload,at=point(data,args.index,args.time_h);
  return args.node_ids.flatMap((object_id,i)=>{
    const n=p.nodes.find(n=>n.node_id===object_id);
    if (!n) invalid("冻结工况中没有节点 "+object_id);
    const role=n.is_outlet?"outlet":n.is_inlet?"inlet":"internal";
    const rows=args.components.map((component,j)=>{
      const metric=n.is_outlet?"effluent":"node";
      const sel=selection(data,{object_id,metric,component});
      return {meta:{id:i+"."+j,object_id,role,component,unit:sel.unit,basis:frozenBasis(data,component,sel)??null,...at},sel};
    });
    if (args.include_volume) rows.push({meta:{id:i+".V",object_id,role,unit:"m³",metric:"volume",...at}});
    return rows;
  });
}

export function metricColumns(data,args) {
  return selections(data,args).map(s=>s.meta);
}

async function reading(data,{meta:m,sel}) {
  if (m.metric==="volume") return m.role==="internal"?{value:data.series.node_data[m.object_id].volume[m.index]}:
    {value:null,reason:"NO_INTERNAL_VOLUME"};
  if (stats.has(m.op)) {
    const {rows:[row]}=aggregate(data,{...m,statistics:[m.op]});
    return {value:m.op==="exceedance" && row.value!==null?[row.value,row.count]:row.value,reason:row.reason};
  }
  const at=i=>m.metric==="inventory"?engineeringPoint(data,m,i,undefined,x=>x.value):measure(data,sel,i);
  if (m.op==="delta") {
    const a=await at(m.indices[0]),b=await at(m.indices[1]);
    return {value:[a,b,a===null || b===null?null:finite(b-a)],...(a===null || b===null?{reason:"ZERO_FLOW"}:{})};
  }
  if (m.op==="peak") {
    const times=data.series.timestamps;
    let value=null,index;
    for (let i=0;i<times.length;i++) {
      if (times[i]<m.from_h || times[i]>m.to_h) continue;
      const y=measure(data,sel,i);
      if (y!==null && (value===null || y>value)) {value=y;index=i;}
    }
    return value===null?{value:null,reason:"NO_SAMPLES"}:{value,peak:{index,time_h:times[index]}};
  }
  const value=await at(m.index);
  return {value,...(value===null && {reason:"ZERO_FLOW"})};
}

export async function readMetrics(data,args) {
  const cols=selections(data,args), values=[], peaks={}, reasons=new Map();
  let valid=0;
  for (const item of cols) {
    let read;
    try {read=await reading(data,item);}
    catch (e) {
      if (e.code!=="METRIC_OVERFLOW") throw e;
      read={value:null,reason:e.code};
    }
    const id=item.meta.id;
    values.push(read.value);
    if (read.peak) peaks[id]=read.peak;
    if (read.reason) {
      if (!reasons.has(read.reason)) reasons.set(read.reason,[]);
      reasons.get(read.reason).push(id);
    } else valid++;
  }
  return {columns:cols.map(c=>c.meta),values,
    metric_status:!cols.length?"not_requested":!valid?"unavailable":valid===cols.length?"complete":"partial",
    ...(reasons.size && {issues:Array.from(reasons,([reason,metric_ids])=>({reason,metric_ids}))}),
    ...(Object.keys(peaks).length && {peaks}),
    checks:{transport:data.replay?(data.replay.passed?"passed":"failed"):"not_checked",
      grid_accuracy:data.grid?"passed":"not_checked"},
    artifact_sha256:data.artifact.checksum,
    ...(args.detail && {transport:data.replay??null,grid_accuracy:data.grid??null})};
}
