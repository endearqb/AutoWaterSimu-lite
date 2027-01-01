import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { Fault } from "../shared/fault.js";
import { fileStamp as stamp, failureDetails, readVerified, unavailableEvidence } from "./run-files.js";
import { metricColumns, readMetrics } from "./batch-metrics.js";
import { contentHash } from "./batch-table.js";
import { insist, liveRows, member, readInput } from "./batch-files.js";
import { kind, selectionIndices, stale } from "./batch-status.js";

// Files can be replaced while a page is displayed. Record cheap identity and
// change stamps for the whole snapshot, then verify the actual bytes on read.
export function evidenceStamp(batch,indices) {
  const rows=indices.map(i=>{
    const row=batch.progress.rows[i];
    if (liveRows.has(row.status) || !row.run_id) return null;
    const dir=path.join(batch.project,"runs",row.run_id);
    return [dir,"run.json","model.snapshot.json","job.json","result.json",
      "artifacts/jobs/job_"+row.run_id+"/time_series.json"].map(f=>stamp(f===dir?dir:path.join(dir,f)));
  });
  return contentHash([stamp(path.join(batch.dir,"manifest.json")),rows]);
}

export function resultQuery(m,args) {
  const {view="summary",detail=false}=args;
  if (view==="state") {
    const {node_ids,components,index,time_h,include_volume}=args;
    return {view,detail,node_ids,components,index,time_h,include_volume};
  }
  let metrics=view==="query"?args.metrics:m.plan.metrics??[];
  if (args.metric_ids) metrics=args.metric_ids.map(id=>{
    const col=metrics.find(x=>x.id===id);
    if (!col) throw new Fault("INVALID_QUERY",422,"指标未预声明，请使用 query",{metric_id:id});
    return col;
  });
  return {view,detail,metrics};
}

function header(batch,query,indices) {
  const m=batch.manifest;
  if (query.view==="summary" && m.metric_columns) return query.metrics.map(metric=>m.metric_columns.find(c=>c.id===metric.id));
  for (const i of indices) {
    let frozen;
    try {frozen=readInput(batch,i,!!batch.progress.rows[i].run_id);}
    catch {continue;} // An invalid member must not hide its intact siblings.
    return metricColumns(frozen,query);
  }
  if (indices.every(i=>!batch.progress.rows[i].run_id))
    throw new Fault("RESULT_UNAVAILABLE",422,"所选工况没有可读取的运行，请用 summary 查看派发状态");
  throw new Fault("ARTIFACT_INVALID",422,"没有可核对的冻结输入");
}

// For wide state matrices, factor repeated metadata without dropping any
// column. Node-major order and compact numeric references remain explicit.
function columnHeader(columns,query) {
  if (query.view!=="state" || columns.length<96) return {columns};
  const {index,time_h}=columns[0];
  const nodes=query.node_ids.map(object_id=>({object_id,role:columns.find(c=>c.object_id===object_id).role}));
  const fields=[],keys=new Map();
  const compact=columns.map(({component,unit,basis,metric,object_id})=>{
    const field={...(component?{component,basis}:{metric}),unit};
    const key=JSON.stringify(field);
    if (!keys.has(key)) {keys.set(key,fields.length);fields.push(field);}
    return [query.node_ids.indexOf(object_id),keys.get(key)];
  });
  return {columns:compact,state_layout:{order:["node_index","field_index"],nodes,fields,index,time_h}};
}

function absent(row,columns,reason,artifact_status,checks) {
  return {...row,artifact_status,metric_status:columns.length?"unavailable":"not_requested",
    checks:checks??{transport:"not_checked",grid_accuracy:"not_checked"},values:columns.map(()=>null),
    issues:[{reason,...(columns.length && {metric_ids:columns.map(c=>c.id)})}]};
}
function diagnostics(m,i,state) {
  const row=m.plan.rows[i], spec=m.inputs[i];
  return {name:row.name??"",labels:Object.fromEntries((m.plan.label_keys??[]).map((k,j)=>[k,row.labels[j]])),
    source_revision:m.base.revision,compute_revision:m.base.compute_revision,engine:m.engine,
    solver_method:spec.solver_method,elapsed_ms:state.elapsed_ms??null,points:spec.points,
    job_sha256:spec.job_sha256,model_sha256:spec.model_sha256,effective_input_sha256:spec.effective_input_sha256,
    ...(state.result_sha256 && {result_sha256:state.result_sha256})};
}

export async function readOne(runs,record,query,signal) {
  if (runs.reader) return runs.reader.read({op:"batch-metrics",dir:record.dir,record:record.r,args:query},signal);
  return readMetrics(readVerified(record,runs.resultCache),query);
}

async function readCase(runs,batch,index,query,columns,signal) {
  if (runs.shutdown.signal.aborted || signal?.aborted) throw new Fault("REQUEST_CANCELLED",409);
  const {manifest:m,progress:p}=batch, state=p.rows[index];
  const row={case_id:state.case_id,run_id:state.run_id??null,execution_status:state.status,
    ...(query.detail && diagnostics(m,index,state))};
  if (!row.run_id || liveRows.has(state.status))
    return absent(row,columns,state.reason??"RUN_"+state.status.toUpperCase(),"not_checked");
  let record;
  try {
    insist(state.reason!=="ARTIFACT_INVALID");
    record=member(batch,index);
    const {r,dir}=record;
    insist(r.status===state.status && r.result_sha256===state.result_sha256);
    if (r.status!=="succeeded") {
      const {error}=failureDetails(dir,r);
      const invalid=error?.code==="ARTIFACT_INVALID";
      return absent({...row,...(query.detail && error && {error})},columns,error?.code??"RUN_"+r.status.toUpperCase(),
        invalid?"invalid":"unavailable",{transport:"not_checked",grid_accuracy:error?.grid_accuracy?"failed":"not_checked"});
    }
    const result=await readOne(runs,record,query,signal);
    const {columns:actual,artifact_sha256,...values}=result;
    const points=Object.fromEntries(actual.flatMap((c,i)=>isDeepStrictEqual(c,columns[i])?[]:
      [[c.id,Object.fromEntries(["index","time_h","indices","from_h","to_h"].filter(k=>c[k]!==undefined).map(k=>[k,c[k]]))]]));
    return {...row,artifact_status:"verified",...values,...(query.detail && {artifact_sha256}),
      ...(Object.keys(points).length && {points})};
  } catch (e) {
    if (["HOST_STOPPING","REQUEST_CANCELLED","RESULT_BUSY","STALE_REFERENCE"].includes(e.code)) throw e;
    if (e.code==="POINT_NOT_FOUND" || e.code==="INVALID_QUERY") return absent(row,columns,e.code,"verified");
    if (e.code==="RESULT_UNAVAILABLE" || unavailableEvidence(e)) return absent(row,columns,"RESULT_UNAVAILABLE","unavailable");
    return absent(row,columns,"ARTIFACT_INVALID","invalid",
      {transport:(record?.r.transport_audit || m.inputs[index].transport_audit)?"unverifiable":"not_checked",
        grid_accuracy:"unverifiable"});
  }
}

export function resultSnapshot(runs,batch,args) {
  if (!batch.accepted) throw new Fault("NOT_STARTED",409,"只可查询已接收的批次");
  const {manifest:m,progress:p}=batch;
  const items=selectionIndices(m.plan,args), query=resultQuery(m,args);
  const evidence=evidenceStamp(batch,items);
  const columns=header(batch,query,items);
  return {
    head:{kind,sim_batch_id:m.sim_batch_id,state:p.state,view:query.view,snapshot_sequence:p.sequence,...columnHeader(columns,query)},
    items,
    verify:()=>{if (evidenceStamp(batch,items)!==evidence) throw stale();},
    async read(i,signal) {
      // Yield even for the in-process adapter. One run occupies at most one reader slot.
      await yieldToHost();
      return readCase(runs,batch,i,query,columns,signal);
    },
    summary:rows=>({page_counts:{
      succeeded:rows.filter(r=>r.execution_status==="succeeded").length,
      verified:rows.filter(r=>r.artifact_status==="verified").length,
      not_checked:rows.filter(r=>r.artifact_status==="not_checked").length,
      valid:rows.filter(r=>r.metric_status==="complete").length,
    }}),
  };
}
