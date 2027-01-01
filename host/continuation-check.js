// Read-only comparison for a segmented run. Preparing and starting a run still
// re-read the parent independently, including for deliberate process changes.
import { isDeepStrictEqual } from "node:util";
import { computeRevision } from "../shared/document.js";
import { displayValue, intensive } from "../shared/intensive.js";
import { Fault } from "../shared/fault.js";
import { applyContinuation, continuationPoint } from "./continuation.js";
import { frozenUnit } from "./frozen-units.js";

const close = (x,y) => Math.abs(x-y) <= 1e-10*Math.max(1,Math.abs(x),Math.abs(y));
const feeds = p => new Map((p.hydraulics?.inlets ?? []).map(n=>[n.node_id,n]));
const table = (model,id) => model.editor.nodes.find(n=>n.id===id)?.forcing;
const flow = (p,id) => p.edges.filter(e=>e.source_node_id===id).reduce((v,e)=>v+e.flow_rate,0);

function compareInlets(source, model, child, time, issue) {
  const parent=source.job.payload, before=feeds(parent), after=feeds(child);
  const inlets=[];
  for (const n of child.nodes.filter(n=>n.is_inlet)) {
    const id=n.node_id, old=parent.nodes.find(v=>v.node_id===id && v.is_inlet);
    if (!old) continue; // Strict process comparison reports added/deleted nodes.
    const a=before.get(id)?.forcing, b=after.get(id)?.forcing;
    const add=(code,hint,details)=>issue(code,hint,{node_id:id,...details});
    if (!!a !== !!b) {
      add("INLET_MODE_CHANGED","两段须同时使用原表切片或相同的常数进水");
      continue;
    }
    let left, right, at=time;
    if (a) {
      const pa=a.source.slice, pb=b.source.slice;
      at=time+(pa?.start_h ?? 0);
      const exact=a.times_h.indexOf(time);
      const i=exact>=0 ? exact : a.times_h.findIndex(t=>Math.abs(t-time)<=4*Number.EPSILON*at);
      const parentIndex=i<0 ? null : i+(pa?.start_index ?? 0);
      const childIndex=pb?.start_index ?? 0;
      inlets.push({node_id:id,absolute_h:at,parent_index:parentIndex,child_index:childIndex,
        child_absolute_h:pb?.start_h ?? 0,source_sha256:b.source.sha256});
      if (pb && b.times_h.at(-1)!==child.parameters.hours)
        add("INLET_DURATION_MISMATCH","请将运行时长与子段切片的首尾间隔对齐",
          {slice_h:b.times_h.at(-1),run_h:child.parameters.hours});
      if (a.source.sha256!==b.source.sha256) {
        add(pa && pb ? "INLET_SOURCE_CHANGED" : "INLET_SOURCE_UNVERIFIED",
          "来源待核，请从同一份完整进水表按原始行号切片");
      }
      if (!isDeepStrictEqual(a.source.mapping,b.source.mapping) || a.interpolation!==b.interpolation ||
          a.source.interval_h!==b.source.interval_h || !isDeepStrictEqual(a.units,b.units) || !isDeepStrictEqual(a.columns,b.columns))
        add("INLET_MAPPING_CHANGED","请核对源列、单位、采样间隔和插值方式");
      // A native import can contain a copied source hash. Also compare the full
      // normalized tables saved in the two models, not just the two endpoints.
      const original=table(source.model,id), next=table(model,id);
      if (!original || !next) add("INLET_SOURCE_UNVERIFIED","请重新导入原表，旧运行缺少完整来源");
      else if (!isDeepStrictEqual(original.times_h,next.times_h) || !isDeepStrictEqual(original.values,next.values))
        add("INLET_DATA_CHANGED","原表数据不同，请恢复原表再选择切片");
      if (i<0 || parentIndex!==childIndex || !close(at,pb?.start_h ?? 0))
        add("INLET_TIME_MISMATCH","子段起点须与父保存点共享同一原始进水样本",
          {parent_index:parentIndex,child_index:childIndex,parent_h:at,child_h:pb?.start_h ?? 0});
      if (i<0) continue;
      left=Object.fromEntries(a.columns.map((k,j)=>[k,a.values[i][j]]));
      right=Object.fromEntries(b.columns.map((k,j)=>[k,b.values[0][j]]));
    } else {
      left={...old.initial_concentrations,flow:flow(parent,id)};
      right={...n.initial_concentrations,flow:flow(child,id)};
    }
    for (const k of ["flow",...parent.component_schema.components]) {
      if (!Object.hasOwn(left,k) || !Object.hasOwn(right,k)) continue;
      const unit=k==="flow" ? "m³/h" : frozenUnit(parent,k);
      if (k!=="flow" && unit!==frozenUnit(child,k)) continue;
      if (!close(left[k],right[k])) {
        const field=k!=="flow" && intensive(parent.component_schema,k);
        const display=field && field.unit===intensive(child.component_schema,k)?.unit;
        const value=x=>display ? displayValue(parent.component_schema,k,x) : x;
        add("INLET_VALUE_MISMATCH","请核对边界行与换算后的数值",
          {column:k,time_h:at,parent:value(left[k]),child:value(right[k]),unit:display ? field.unit : unit});
        break;
      }
    }
  }
  return inlets;
}

export function checkLink(source, model, payload, {parent_index, parent_mode:mode="continue"}) {
  const point=continuationPoint(source,model.project_id,parent_index);
  const previous=source.job.payload, issues=[];
  const issue=(code,hint,fields={})=>issues.push({code,hint,...fields});
  if (source.replay?.passed===false)
    issue("PARENT_AUDIT_FAILED","父段输运重放未通过，请先核对运行结果中的水量、混合和物料偏差");
  else if (!source.replay && source.job.metadata?.transport_audit===1)
    issue("PARENT_AUDIT_MISSING","父段缺少要求的输运重放，请核对完整产物后再作整跑对照");
  if (!isDeepStrictEqual(previous.component_schema,payload.component_schema))
    issue("COMPONENT_SCHEMA_CHANGED","请核对组分顺序、单位与计量基准");
  for (const field of ["solver_method","tolerance","max_step_h","steps_per_hour"]) {
    const a=previous.parameters[field], b=payload.parameters[field];
    if (a!==b) issue("SOLVER_CHANGED","请恢复父段的求解和保存设置",{field,parent:a ?? null,child:b ?? null});
  }
  if (source.record.engine && source.record.engine!=="numpy")
    issue("ENGINE_CHANGED","普通续算使用 NumPy，请用同一引擎重算首段",{parent:source.record.engine,child:"numpy"});
  const inlets=compareInlets(source,model,payload,point.seed.time_h,issue);
  for (const n of payload.nodes) {
    if (n.is_inlet || n.is_outlet || n.volume_mode==="variable") continue;
    const saved=point.nodes.find(row=>row.id===n.node_id);
    if (saved && !close(saved.volume,n.initial_volume))
      issue("FIXED_VOLUME_MISMATCH","请核对定容池的保存水量和设定容积",
        {node_id:n.node_id,parent:saved.volume,child:n.initial_volume,unit:"m³"});
  }
  // Use exactly the production inheritance and clipping rules on an ephemeral input.
  const check = (target, options) => {
    try { return applyContinuation(target,model,source,parent_index,options).summary; }
    catch (e) {
      if (!(e instanceof Fault)) throw e;
      issue(e.code,e.code==="PARENT_MODEL_CHANGED" ? "恢复原工艺后再续算，改工艺只能作为独立播种工况" :
        "请核对父保存点与子段设置",{detail:e.message.slice(0,500)});
      return null;
    }
  };
  const strict=check(mode==="seed" ? structuredClone(payload) : payload,{});
  const summary=mode==="seed" ? check(payload,{mode}) : strict;
  const compatible=mode==="continue" && !issues.length;
  const status=compatible ? "matched" : mode==="seed" && summary ? "seed_only" :
    issues.some(i=>i.code==="INLET_SOURCE_UNVERIFIED") ? "unverified" : "mismatch";
  const change=issues.some(i=>i.code==="PARENT_MODEL_CHANGED") ? "process" :
    issues.length ? "settings_or_inputs" : source.model.revision===model.revision ? "unchanged" :
      inlets.some(n=>!isDeepStrictEqual(table(source.model,n.node_id)?.window,table(model,n.node_id)?.window)) ? "slice" :
      previous.parameters.hours!==payload.parameters.hours ? "duration" : "layout";
  return {status,compatible,started:false,revision_change:change,
    parent:{run_id:point.seed.run_id,revision:point.seed.revision,compute_revision:computeRevision(source.model),
      index:point.seed.index,time_h:point.seed.time_h,is_last:point.seed.index===source.series.timestamps.length-1,
      sha256:point.seed.artifact_sha256},
    child:{model_id:model.project_id,revision:model.revision,compute_revision:computeRevision(model),hours:payload.parameters.hours},
    continuation:summary,roundoff:summary?.roundoff ?? {count:0,min:0,items:[]},
    issues:issues.slice(0,24),issue_count:issues.length,inlets:inlets.slice(0,24),inlet_count:inlets.length};
}
