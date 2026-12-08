// Independent evaluation of an authored plant. Nothing here is needed to build a continuation.
import { createHash } from "node:crypto";
import dry from "../lib/bsm1-dry.json" with {type:"json"};
import branches from "../lib/bsm1-branches.json" with {type:"json"};
import { hasIdentityTransform, plant } from "./bsm1.js";
import { steadyEvaluation, authoredComparison } from "./bsm1-steady-evaluation.js";
import { weatherComparison } from "./bsm1-weather.js";
import { Fault } from "../shared/fault.js";

const standards = { dry, ...branches };
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const close = (x,y) => Number.isFinite(x) && Math.abs(x-y) <= 1e-10 * Math.max(1,Math.abs(y));

function standardInflow(f, standard) {
  const columns = [...plant.component_schema.components,"flow"].map(k=>f.columns.indexOf(k));
  return columns.every(c=>c>=0) && f.times_h.length===1345 && f.interpolation==="linear" &&
    f.times_h.every((t,i)=>t===i/4 && columns.every((c,j)=>close(f.values[i][c],standard.forcing[i][j]/(j===13?24:1))));
}
function standardFlows(payload,roles) {
  const rules = new Map(payload.hydraulics.edges.map(e=>[e.edge_id,e]));
  const pumps = ["internal","RAS","WAS"];
  // Verify both the constant and the inlet-dependent part of every hydraulic edge.
  for (const e of plant.edges) {
    const actual = payload.edges.find(v=>v.source_node_id===roles[e.source_node_id] && v.target_node_id===roles[e.target_node_id]);
    const rule = rules.get(actual?.edge_id);
    const slope = ["in","clarifier_feed","discharge","bio_1","bio_2","bio_3","bio_4","up_2","up_3","up_4","up_5"].includes(e.edge_id) ? 1 : 0;
    if (!rule || !hasIdentityTransform(actual) || rule.rule !== (pumps.includes(e.edge_id)?"fixed":e.edge_id==="in"?"inlet":"balance") ||
        rule.coefficients.length!==1 || !close(rule.coefficients[0],slope) || !close(rule.offset+slope*18446/24,e.flow_rate)) return false;
  }
  return true;
}
export function weatherAssessment(payload, source, seed) {
  const feeds = payload.hydraulics?.inlets;
  if (feeds?.length!==1 || !feeds[0].forcing) return null;
  const f = feeds[0].forcing;
  const weather = Object.keys(standards).find(w=>standards[w].forcing_sha256===f.source.sha256);
  const evaluation = weather && steadyEvaluation(payload);
  if (!evaluation?.roles) return null;
  const roles=evaluation.roles, issues=[];
  const params=payload.parameters;
  if (!standardInflow(f,standards[weather]) || !standardFlows(payload,roles)) issues.push("标准进水或水力规则不符");
  if (params.hours!==336 || params.steps_per_hour!==4 || params.tolerance!==1e-9 || params.max_step_h!==0.05)
    issues.push("需要 336 h、每小时 4 点、容差 1e-9 和内部最大步长 0.05 h");
  const parent=source.job.payload, wet=weather!=="dry";
  if (seed.index!==source.series.timestamps.length-1 || seed.index!==(wet?1344:2400) || seed.time_h!==(wet?336:2400))
    issues.push("父运行保存点与标准工况历史不同");
  if (!issues.length) {
    if (wet) {
      if (source.weatherReference?.weather!=="dry" || !authoredWeatherComparison(source).benchmark.passed)
        issues.push("湿天气需要已核验的手搭旱天末点");
    } else {
      const base=steadyEvaluation(parent);
      if (!base?.standard_inputs || !authoredComparison(source,base).benchmark.passed)
        issues.push("旱天需要已核验的手搭稳态末点");
    }
  }
  return {weather,roles,standard_history:!issues.length,issues};
}

export function authoredWeatherComparison(data) {
  const ref=data.weatherReference, seed=data.job.metadata.continuation;
  if (!ref || !seed || !Object.hasOwn(standards,ref.weather) || ref.state_sha256!==seed.state_sha256 ||
      ref.parent_run_id!==seed.run_id || ref.forcing_sha256!==standards[ref.weather].forcing_sha256)
    throw new Fault("REFERENCE_UNAVAILABLE",422,"此运行缺少与父保存点相符的逐组分参考");
  const standard=standards[ref.weather];
  const roles=ref.roles, edge=data.job.payload.edges.find(e=>e.source_node_id===roles.L1 && e.target_node_id===roles.effluent);
  if (!edge) throw new Fault("ARTIFACT_INVALID",422,"缺少实算上清出水边");
  const meta={...standard,seed,benchmark:"bsm1_open_"+ref.weather};
  const selection={top:data.series.node_data[roles.L1], q:data.series.edge_data[edge.edge_id].flow_rate};
  const iwa=weatherComparison(data,meta,selection).benchmark;
  const result=weatherComparison(data,{...meta,reference:ref.curve,reference_sha256:hash(ref.curve),
    reference_seed_sha256:seed.state_sha256,reference_source:"WeatherPlant · 逐组分沉降 · 真实父末点",
    atol:0.0005,rtol:0.002},selection);
  result.benchmark.reference_mode="layer";
  result.benchmark.standard_history=true;
  result.benchmark.passed &&= !!data.replay?.passed;
  result.benchmark.iwa=Object.fromEntries(["nh","tss"].map(key=>{
    const actual=result.benchmark[key].week_mean, c=iwa[key].reference_week_mean, appendix=standard.published_week[key];
    return [key,{c_week:c,c_delta:actual-c,c_percent:100*(actual-c)/c,c_rmse:iwa[key].rmse,
      appendix_week:appendix,appendix_delta:actual-appendix,appendix_percent:100*(actual-appendix)/appendix}];
  }));
  return result;
}
