import fs from "node:fs";
import path from "node:path";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { batchLimits as limits } from "../shared/batch-schema.js";
import { runSeconds } from "../shared/solver-settings.js";
import { Fault } from "../shared/fault.js";
import { entryLimit as maxEntries } from "./backup-format.js";
import { metricColumns } from "./batch-metrics.js";
import { applyRow, bound, contentHash, expandTable } from "./batch-table.js";
import { baseIdentity, finishedBatches, freezeBase, freezeRow, loadBatch, seal, validatePlanFiles } from "./batch-files.js";

export function runtimeId(runs,runtime=runs.projects.runtime?.() ?? {python:process.env.AW_PYTHON}) {
  const {python,source,manifest}=runtime;
  const file=python && fs.statSync(python,{throwIfNoEntry:false});
  return contentHash({epoch:runs.environmentEpoch??0,python,source,manifest,
    file:file && [file.dev,file.ino,file.size,file.mtimeMs,file.ctimeMs]});
}

// Count the portable project, not exported archives, logs, other projects
// in the workspace or ephemeral review files. Never read series into memory.
function backupSize(dir) {
  let bytes=0,files=0;
  function walk(root,depth) {
    for (const item of fs.readdirSync(root,{withFileTypes:true})) {
      if (item.name.startsWith(".")) continue;
      const file=path.join(root,item.name);
      if (item.isDirectory() && (depth===0 ? ["runs","scenarios","batches"].includes(item.name) : depth<5))
        walk(file,depth+1);
      if (!item.isFile()) continue;
      if (depth===0 ? !/^(?:model|udm-draft(?:-[0-9a-f]{64})?)\.json$/.test(item.name) :
        !/^(?:run|scenario|job|model\.snapshot|reference-input|result|time_series|manifest|progress|base)\.json$/.test(item.name))
        continue;
      bytes+=fs.statSync(file).size;
      files++;
    }
  }
  walk(dir,0);
  return {bytes,files};
}
export function outputBytes({saved_values,points,rows=1}) {
  return saved_values*24+points*24+rows*32768;
}
export function checkSpace(stage,budget) {
  const disk=fs.statfsSync(stage);
  const available=disk.bsize*disk.bavail;
  if (available<budget.required_free_bytes)
    throw new Fault("INSUFFICIENT_SPACE",507,"预计剩余空间不足，请减少行数或保存点",
      {available,required:budget.required_free_bytes});
}

function sourceRows(original,args) {
  const {input_checks:_checks,...plan}=original;
  const rows=args.case_ids.map(case_id=>{
    const prior=plan.rows.find(r=>r.case_id===case_id);
    if (!prior) throw new Fault("INVALID_INPUT",422,"找不到来源行",{case_id});
    return args.replacement_rows?.find(r=>r.case_id===case_id)??prior;
  });
  return {...plan,rows,source_sim_batch_id:args.source_sim_batch_id,
    ...(args.time_limit_sec!==undefined && {time_limit_sec:args.time_limit_sec})};
}

export function resolvePlan(batch,entry,args,current) {
  const source=args.source_sim_batch_id??args.plan?.source_sim_batch_id;
  if (!source) return {model:current,plan:args.plan};
  const old=loadBatch(batch.project,source,entry,current.project_id);
  if (!finishedBatches.has(old.progress.state)) throw new Fault("INVALID_INPUT",422,"来源批次尚未结束");
  const base=validatePlanFiles(old), m=old.manifest;
  const history=!!args.source_sim_batch_id;
  const plan=history?{...sourceRows(m.plan,args),engine:m.engine}:args.plan;
  const changes=[];
  for (const r of plan.rows) {
    const before=m.plan.rows.find(x=>x.case_id===r.case_id);
    if (!before) {changes.push({case_id:r.case_id,added:true});continue;}
    for (const [i,c] of plan.columns.entries()) {
      const j=m.plan.columns.findIndex(x=>x.id===c.id), from=before.values[j];
      if (from!==r.values[i] || j<0 || contentHash(c)!==contentHash(m.plan.columns[j]))
        changes.push({case_id:r.case_id,column_id:c.id,from:from??null,to:r.values[i]});
    }
  }
  const sourceInfo={sim_batch_id:source,plan_sha256:m.plan_sha256,baseline:history?"historical":"current",
    base:m.base,compute_changed:m.base.compute_sha256!==baseIdentity(current).compute_sha256,
    time_limit_sec:m.time_limit_sec,worker_version:m.worker_version,changes};
  return {model:history?base:current,plan,source:sourceInfo};
}

export function issue(error,row,table) {
  if (!(error instanceof Fault)) return {code:"STORAGE_ERROR",message:"无法读写或验证批次文件"};
  const ctx=error.context??{};
  const item={code:error.code,message:error.message.slice(0,500)};
  for (const k of ["case_id","column_id","object_id","field","column_ids","limit","actual","unit","required","available"])
    if (ctx[k]!==undefined) item[k]=ctx[k];
  if (row) {
    item.case_id=row.case_id;
    const node=ctx.reactors?.[0]?.node_id ?? ctx.node_id;
    if (node) item.object_id=node;
    if (!item.column_id && table) {
      const related=table.targets.filter(t=>!item.object_id || t.object_id===item.object_id);
      item.column_ids=[...new Set(related.map(t=>t.column_id))];
      if (item.column_ids.length===1) item.column_id=item.column_ids[0];
    }
  }
  return item;
}

export async function checkTable(runs,entry,batch,request,current) {
  const {signal}=batch.controller;
  const {model,plan,source}=resolvePlan(batch,entry,request,current);
  bound("plan_bytes",Buffer.byteLength(JSON.stringify(plan)),limits.request);
  const table=expandTable(model,plan);
  const m=batch.manifest;
  Object.assign(m,{plan,source,targets:table.targets,column_summary:table.column_summary,inputs:[],
    time_limit_sec:plan.time_limit_sec??runSeconds.default,current:baseIdentity(current)});
  const budget=m.budget={rows:plan.rows.length,columns:plan.columns.length,expanded_targets:table.targets.length,
    metrics:plan.metrics?.length??0,time_limit_sec:plan.rows.length*m.time_limit_sec,points:0,saved_values:0,staged_bytes:0};
  bound("time_limit_sec",budget.time_limit_sec,limits.seconds);
  fs.mkdirSync(batch.dir,{mode:0o700});
  Object.assign(m,freezeBase(batch.dir,model));
  budget.staged_bytes=m.base_bytes;
  m.engine="numpy";
  if (runs.projects.engines && !runs.projects.engines.includes(m.engine))
    throw new Fault("UNSUPPORTED_ENGINE",422,"当前环境没有可用于整批的引擎");
  const validation={passed:new Set(),hits:0};
  m.environment=runtimeId(runs);
  const args={model_id:m.project_id,expected_generation:m.generation,time_limit_sec:m.time_limit_sec,engine:m.engine};
  for (const row of plan.rows) {
    await yieldToHost();
    if (signal.aborted) throw new Fault("REQUEST_CANCELLED",409);
    let stop=false;
    try {
      const copy=applyRow(model,table,row);
      const r=await runs.buildReview(entry,args,signal,{model:copy,validation});
      signal.throwIfAborted();
      m.worker_version??=r.review.worker_version;
      if (m.worker_version!==r.review.worker_version ||
          (source?.baseline==="historical" && m.worker_version!==source.worker_version))
        throw new Fault("ENV_NOT_READY",409,"计算组件与冻结来源不一致，请选择当前基准重新提交");
      const columns=metricColumns(r,{metrics:plan.metrics??[]});
      m.metric_columns??=columns;
      const spec=freezeRow(batch.dir,r);
      m.inputs.push(spec);
      budget.saved_values+=spec.saved_values;
      budget.staged_bytes+=spec.bytes;
      budget.points+=spec.points;
      bound("saved_values",budget.saved_values,limits.saved);
      bound("staged_bytes",budget.staged_bytes,limits.staged);
    } catch (e) {
      if (signal.aborted || !(e instanceof Fault)) throw e;
      batch.errors.push(issue(e,row,table));
      stop=e.status>=500 || ["ENV_NOT_READY","PROJECT_CHANGED","REQUEST_CANCELLED"].includes(e.code) ||
        budget.staged_bytes>limits.staged || budget.saved_values>limits.saved;
    }
    batch.checked++;
    batch.progress.sequence++;
    if (stop) break;
  }
  if (batch.errors.length) return;
  budget.estimated_output_bytes=outputBytes(budget);
  budget.required_free_bytes=budget.estimated_output_bytes+budget.staged_bytes+2*Math.max(...m.inputs.map(r=>r.bytes));
  const existing=backupSize(batch.project);
  budget.estimated_backup_bytes=existing.bytes+budget.staged_bytes+budget.estimated_output_bytes;
  // Archive descriptor, three batch documents, and up to five files per completed member.
  budget.estimated_backup_files=existing.files+4+5*budget.rows;
  budget.backup_warning=budget.estimated_backup_bytes>limits.backup || budget.estimated_backup_files>maxEntries;
  checkSpace(batch.dir,budget);
  m.expires_at=Date.now()+limits.ttl;
  batch.manifest=seal(m);
}
