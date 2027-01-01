// Window statistics use every verified saved point. Never integrate a downsampled chart.
import { finite, invalid, selection, measure, edgePoint } from "./result-metrics.js";
import { loadUnit, molarConcentration } from "../shared/udm-units.js";

const statistics = ["mean","total_load","exceedance","quantile"];
export function validateAggregate(q) {
  if (q.mode !== "aggregate") {
    if (q.statistics !== undefined || q.threshold !== undefined || q.p !== undefined) invalid("统计参数仅用于 aggregate");
    return;
  }
  if (q.compare_run_id !== undefined || !["node","effluent","edge"].includes(q.metric) ||
      !q.object_id || typeof q.component !== "string" || !q.component)
    invalid("aggregate 需要单场运行、metric（node、effluent 或 edge）、object_id 和 component");
  const stats = q.statistics;
  if (!Array.isArray(stats) || !stats.length || stats.length > statistics.length ||
      new Set(stats).size !== stats.length || stats.some(k => !statistics.includes(k)))
    invalid("statistics 需从 mean、total_load、exceedance、quantile 中选择，不得重复");
  if (stats.includes("exceedance") ? !Number.isFinite(q.threshold) : q.threshold !== undefined)
    invalid("仅统计 exceedance 时须提供与读数同单位的有限 threshold");
  if (stats.includes("quantile") ? !Number.isFinite(q.p) || q.p < 0 || q.p > 1 : q.p !== undefined)
    invalid("仅统计 quantile 时须提供 0–1 的 p");
}

function sample(data, sel, index) {
  const time_h = data.series.timestamps[index];
  if (sel.metric === "node") {
    const value = measure(data,sel,index);
    return {time_h,value,weight:1,weighted:value};
  }
  let weight=0, weighted=0;
  for (const edge of sel.boundary) {
    const x = edgePoint(data,sel,edge,index);
    weight = finite(weight+x.q);
    weighted = finite(weighted+x.flux);
  }
  weighted = finite(weighted/(sel.native?.reportFactor ?? 1));
  return {time_h,weight,weighted,value:weight ? finite(weighted/weight) : null};
}

// Interpolate the instantaneous reading, Q, and Q*C independently. A missing reading
// breaks the threshold interval but has well-defined zero Q and zero transported mass.
function cut(times, time_h, get) {
  const right = times.findIndex(t => t >= time_h);
  const b = get(right);
  if (b.time_h === time_h) return {...b,left_index:right,right_index:right,interpolated:false};
  const a = get(right-1), t = (time_h-a.time_h)/(b.time_h-a.time_h);
  const mix = key => finite((1-t)*a[key] + t*b[key]);
  return {time_h,left_index:right-1,right_index:right,interpolated:true,
    value:a.value === null || b.value === null ? null : mix("value"),weight:mix("weight"),weighted:mix("weighted")};
}

export function aggregate(data, q) {
  const times=data.series.timestamps, from=q.from_h ?? times[0], to=q.to_h ?? times.at(-1);
  if (from < times[0] || to > times.at(-1) || from > to) invalid("时间窗超出运行的保存范围");
  const sel=selection(data,q), get=i=>sample(data,sel,i), node=sel.metric==="node";
  const start=cut(times,from,get), end=cut(times,to,get);
  const values = [], quantile=q.statistics.includes("quantile"), exceed=q.statistics.includes("exceedance");
  let numerator=0, denominator=0, coverage=0, count=0, duration=0, prev=start;
  let startsInEvent=false, endsInEvent=false, previousCovered=false;
  const above = v => v === null ? null : v > q.threshold;
  function integrate(next) {
    const a=prev.value, b=next.value, dt=next.time_h-prev.time_h;
    if (!dt) return;
    numerator=finite(numerator + dt*(prev.weighted/2+next.weighted/2));
    denominator=finite(denominator + dt*(prev.weight/2+next.weight/2));
    if (a !== null && b !== null) {
      coverage+=dt;
      if (exceed && (above(a) || above(b))) {
        if (!above(a) || prev === start || !previousCovered) count++;
        // An isolated wet endpoint cannot join two events across a zero-flow gap.
        if (prev === start) startsInEvent=above(a);
        if (next.time_h === to) endsInEvent=above(b);
        duration+=above(a) && above(b) ? dt : dt*finite((Math.max(a,b)-q.threshold)/Math.abs(b-a));
      }
    }
    previousCovered=a !== null && b !== null;
    prev=next;
  }
  for (let i=start.right_index;i<=end.left_index;i++) {
    const point=get(i);
    if (quantile && point.value !== null) values.push(point.value);
    integrate(point);
  }
  integrate(end);
  const span=to-from, zero=!span, saved=end.left_index-start.right_index+1;
  const {metric,object_id,component,unit,native}=sel;
  const bounds=({time_h,left_index,right_index,interpolated,value})=>({time_h,left_index,right_index,interpolated,value});
  const info={metric,object_id,component,unit,...sel.intensive,from_h:from,to_h:to,start:bounds(start),end:bounds(end),
    saved_points:saved,coverage_h:coverage,interpolation:"linear",integration:"trapezoid"};
  const rows=q.statistics.map(statistic=>{
    if (statistic==="mean") return {statistic,unit,method:node ? "time_weighted" : "flow_weighted",
      numerator,denominator,weight_unit:node ? "h" : "m³",
      ...(denominator ? {value:finite(numerator/denominator)} : {value:null,reason:zero ? "ZERO_DURATION" : "ZERO_FLOW"})};
    if (statistic==="total_load") {
      if (sel.intensive) return {statistic,value:null,reason:"INTENSIVE_QUANTITY"};
      if (node) return {statistic,value:null,reason:"NO_FLOW_PATH"};
      const totalUnit=native ? native.display : loadUnit(unit).replace(/\/h$/,"");
      return {statistic,unit:totalUnit,method:"integrated_flux",value:native || molarConcentration(unit) ? numerator : numerator/1000};
    }
    if (statistic==="exceedance") return {statistic,unit:"h",threshold:q.threshold,threshold_unit:unit,method:"strict_above_linear",
      starts_above:above(start.value),ends_above:above(end.value),
      starts_in_event:startsInEvent,ends_in_event:endsInEvent,
      ...(coverage || zero ? {count,value:duration} : {count:null,value:null,reason:"NO_COVERAGE"})};
    values.sort((a,b)=>a-b);
    const at=(values.length-1)*q.p, lo=Math.floor(at), hi=Math.ceil(at), fraction=at-lo;
    return {statistic,unit,p:q.p,samples:values.length,method:"saved_points_linear",
      ...(values.length ? {value:finite((1-fraction)*values[lo]+fraction*values[hi])} : {value:null,reason:"NO_SAMPLES"})};
  });
  return {selection:info,rows};
}
