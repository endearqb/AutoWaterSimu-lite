import fs from "node:fs";
import path from "node:path";
import validators from "../lib/contracts.cjs";
import { Fault } from "../shared/fault.js";
import { computeRevision } from "../shared/document.js";
import { computeDigest,digest } from "./projects.js";
import { checked, frozenByteLimit, jsonBytes, ownedRecord, readBytes, readJSON, uuid } from "./run-files.js";
import { syncDirectory, writeJson } from "./json-file.js";
import { contentHash, effectiveInputHash, expandTable } from "./batch-table.js";

export const liveRows=new Set(["pending","preparing","running","stopping"]);
export const finishedBatches=new Set(["succeeded","partial","failed","cancelled","interrupted"]);
export const finishedReviews=new Set(["check_failed","expired","stale","replaced","rejected","cancelled"]);
export const missing=()=>new Fault("BATCH_NOT_FOUND",404,"请在当前项目核对计算批次编号");
export const now=()=>new Date().toISOString();
export function insist(valid,detail="批次清单或成员摘要不符") {
  if (!valid) throw new Fault("ARTIFACT_INVALID",422,detail);
}
export function folder(project,id) {
  if (typeof id!=="string" || !uuid.test(id)) throw missing();
  return path.join(project,"batches",id);
}
export function listIds(project) {
  const root=path.join(project,"batches");
  return fs.existsSync(root) ? fs.readdirSync(checked(root)).filter(id=>uuid.test(id)) : [];
}

export function baseIdentity(model) {
  return {revision:model.revision,compute_revision:computeRevision(model),compute_sha256:computeDigest(model)};
}

export function freezeBase(dir,base) {
  const bytes=jsonBytes(base);
  if (bytes.length>frozenByteLimit) throw new Fault("INPUT_TOO_LARGE",422,"冻结基准超过 8 MiB");
  writeJson(path.join(dir,"base.json"),base);
  return {base_sha256:digest(bytes),base_bytes:bytes.length,base:baseIdentity(base)};
}
export function readBase({manifest:m,dir}) {
  const bytes=readBytes(path.join(dir,"base.json"),frozenByteLimit);
  insist(digest(bytes)===m.base_sha256,"冻结基准摘要错误");
  const base=JSON.parse(bytes);
  insist(base.project_id===m.project_id && contentHash(baseIdentity(base))===contentHash(m.base));
  return base;
}

export function freezeRow(dir,input) {
  const {model,job,review:r}=input;
  const stage=path.join(dir,".aw-inputs",r.run_id);
  fs.mkdirSync(stage,{recursive:true,mode:0o700});
  checked(stage);
  writeJson(path.join(stage,"model.snapshot.json"),model);
  writeJson(path.join(stage,"job.json"),job);
  const {hours,steps_per_hour}=job.payload.parameters;
  return {reserved_id:r.run_id,model_sha256:r.model_sha256,job_sha256:r.job_sha256,
    effective_input_sha256:effectiveInputHash(model,job),defaults:r.defaults,
    ...(job.metadata?.transport_audit && {transport_audit:1}),
    ...(r.input_summary.evaluation && {evaluation:r.input_summary.evaluation}),
    parameters:r.parameters,solver_method:job.metadata.solver,points:hours*steps_per_hour+1,
    saved_values:r.input_summary.saved_values,bytes:jsonBytes(model).length+jsonBytes(job).length};
}

export function readInput(batch,index,dispatched=false) {
  const {manifest:m,dir}=batch, spec=m.inputs[index];
  insist(uuid.test(spec.reserved_id));
  const file=dispatched ? path.join(batch.project,"runs",spec.reserved_id) : path.join(dir,".aw-inputs",spec.reserved_id);
  const get=(name,hash)=>{
    const bytes=readBytes(path.join(file,name),frozenByteLimit);
    insist(digest(bytes)===hash,"工况 "+m.plan.rows[index].case_id+" 冻结文件摘要错误");
    return JSON.parse(bytes);
  };
  const model=get("model.snapshot.json",spec.model_sha256),job=get("job.json",spec.job_sha256);
  const requester=job.context.requested_by===m.owner;
  insist(model.project_id===m.project_id && job.request_id===spec.reserved_id &&
    job.job_id==="job_"+spec.reserved_id && requester &&
    spec.effective_input_sha256===effectiveInputHash(model,job));
  return {model,job,review:{run_id:spec.reserved_id,job_sha256:spec.job_sha256,model_sha256:spec.model_sha256,
    engine:m.engine,worker_version:m.worker_version,defaults:spec.defaults,time_limit_sec:m.time_limit_sec,
    input_summary:{evaluation:spec.evaluation}}};
}

// Hash the immutable document. The approved digest is never changed by progress or reads.
export function seal(manifest) {
  const {plan_sha256:_hash,...body}=manifest;
  return {...body,plan_sha256:contentHash(body)};
}
export function saveProgress(batch) {
  const p=batch.progress;
  p.sequence++;
  p.updated_at=now();
  writeJson(path.join(batch.dir,"progress.json"),{...p,sha256:contentHash(p)});
}
export function verifiedProgress(manifest,value) {
  const {sha256,...p}=value;
  insist(sha256===contentHash(p) && p.version===1 && p.sim_batch_id===manifest.sim_batch_id &&
    p.plan_sha256===manifest.plan_sha256 && Number.isSafeInteger(p.sequence) && p.sequence>0 &&
    Number.isFinite(Date.parse(p.accepted_at)) && Number.isFinite(Date.parse(p.updated_at)) &&
    (finishedBatches.has(p.state) || ["starting","running","stopping"].includes(p.state)) &&
    Array.isArray(p.rows) && p.rows.length===manifest.plan.rows.length);
  const ended=finishedBatches.has(p.state);
  insist(ended===Number.isFinite(Date.parse(p.finished_at)) &&
    (!p.stop_reason || ["cancelled","interrupted"].includes(p.stop_reason)) &&
    (p.state!=="stopping" || !!p.stop_reason));
  let active,undispatched=false;
  for (const [i,r] of p.rows.entries()) {
    insist(r.case_id===manifest.plan.rows[i].case_id && (liveRows.has(r.status) ||
      ["succeeded","failed","timed_out","cancelled","interrupted","skipped"].includes(r.status)) &&
      (!ended || !liveRows.has(r.status)) &&
      (["pending","skipped"].includes(r.status) ? !r.run_id : r.run_id===manifest.inputs[i].reserved_id));
    if (["pending","skipped"].includes(r.status)) {
      undispatched=true;
      insist(r.status==="pending" ? !ended : ended && !!r.reason);
    } else {
      insist(!undispatched && !active);
      if (liveRows.has(r.status)) active=r.case_id;
    }
  }
  insist(p.current_case_id===active);
  if (p.state==="starting") insist(p.rows.every(r=>r.status==="pending"));
  if (ended && !p.error && !["cancelled","interrupted"].includes(p.state))
    insist(!undispatched && p.state===summarizeRows(p.rows));
  if (p.state==="partial" || p.state==="succeeded")
    insist(!undispatched && !p.error && p.state===summarizeRows(p.rows));
  return p;
}
export function verifyManifest(m,id,owner,projectId) {
  insist(m?.version===1 && m.kind==="simulation_batch" && m.sim_batch_id===id && uuid.test(id) &&
    m.owner===owner && m.project_id===projectId && m.plan_sha256===seal(m).plan_sha256 &&
    validators.batch_plan(m.plan) && Number.isFinite(Date.parse(m.created_at)) &&
    new Set(m.plan.rows.map(r=>r.case_id)).size===m.plan.rows.length &&
    Array.isArray(m.inputs) && m.inputs.length===m.plan.rows.length && m.inputs.length>0 &&
    m.inputs.every(r=>uuid.test(r.reserved_id)) && new Set(m.inputs.map(r=>r.reserved_id)).size===m.inputs.length);
}
export function loadBatch(project,id,entry,modelId) {
  const dir=folder(project,id);
  if (!fs.existsSync(dir)) throw missing();
  try {
    const m=readJSON(path.join(checked(dir),"manifest.json"),frozenByteLimit);
    if (m.owner!==entry.sessionId || m.project_id!==modelId) throw missing();
    verifyManifest(m,id,entry.sessionId,modelId);
    const progress=verifiedProgress(m,readJSON(path.join(dir,"progress.json"),frozenByteLimit));
    return {project,dir,manifest:m,progress,accepted:true};
  } catch (err) {
    if (err instanceof Fault) throw err;
    throw new Fault("ARTIFACT_INVALID",422,"无法核对批次清单或进度记录");
  }
}
export function validatePlanFiles(batch) {
  const {manifest:m}=batch;
  verifyManifest(m,m.sim_batch_id,m.owner,m.project_id);
  const base=readBase(batch);
  const table=expandTable(base,m.plan);
  insist(contentHash(table.targets)===contentHash(m.targets) && contentHash(table.column_summary)===contentHash(m.column_summary));
  return base;
}
export function checkMember(m,i,r) {
  const spec=m.inputs[i];
  insist(r.sim_batch_id===m.sim_batch_id && r.case_id===m.plan.rows[i].case_id && r.owner===m.owner &&
    r.model_id===m.project_id && r.run_id===spec.reserved_id && r.job_sha256===spec.job_sha256 &&
    r.model_sha256===spec.model_sha256 && r.effective_input_sha256===spec.effective_input_sha256 &&
    r.job_id==="job_"+r.run_id && r.worker_version===m.worker_version && r.engine===m.engine,
  "运行与所属计算批次不匹配");
}
// A successful receipt is written only after exit and the result digest.
// Checking its shape here does not replace verification when reading values.
export function checkRecoveryRecord(r) {
  insist(typeof r.created_at==="string" && Number.isFinite(Date.parse(r.created_at)));
  if (r.result_sha256!==undefined)
    insist(typeof r.result_sha256==="string" && /^[0-9a-f]{64}$/.test(r.result_sha256));
  if (liveRows.has(r.status)) return;
  insist(["succeeded","failed","interrupted","timed_out","cancelled"].includes(r.status) &&
    typeof r.finished_at==="string" && Number.isFinite(Date.parse(r.finished_at)));
  if (r.status==="succeeded") insist(r.exit_code===0 && r.result_sha256!==undefined);
}
// A stop is journaled for the whole batch before the child is signalled.
// On restart, a still-live child receipt may predate that decision.
export function committedStop(dir,r) {
  if (!r.sim_batch_id) {
    insist(r.case_id===undefined);
    return;
  }
  checkRecoveryRecord(r);
  const batch=loadBatch(path.dirname(path.dirname(dir)),r.sim_batch_id,{sessionId:r.owner},r.model_id);
  const {progress:p,manifest:m}=batch;
  const index=p.rows.findIndex(row=>row.run_id===r.run_id);
  insist(index>=0 && p.rows[index].case_id===r.case_id);
  checkMember(m,index,r);
  if (p.state==="stopping" && p.rows[index].status==="stopping") return p.stop_reason;
}

export function member(batch,index) {
  const {manifest:m,progress:p}=batch;
  const id=p.rows[index].run_id;
  insist(id && id===m.inputs[index].reserved_id);
  const dir=path.join(batch.project,"runs",id);
  const r=ownedRecord(checked(dir),id,m.owner,m.project_id);
  checkMember(m,index,r);
  return {dir,r};
}

// Stage and final directory share a filesystem. The rename is the acceptance
// point, including all reserved identities and the zero-dispatch progress file.
export function publishBatch(batch) {
  const {manifest:m}=batch, dst=folder(batch.project,m.sim_batch_id);
  const root=path.dirname(dst);
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  checked(root);
  insist(!fs.existsSync(dst));
  writeJson(path.join(batch.dir,"manifest.json"),m);
  saveProgress(batch);
  fs.renameSync(batch.dir,dst);
  batch.dir=dst;
  batch.accepted=true;
  syncDirectory(root);
}

export function summarizeRows(rows) {
  if (rows.every(r=>r.status==="succeeded")) return "succeeded";
  return rows.some(r=>r.status==="succeeded")?"partial":"failed";
}

export function completeBatch(batch,state,error) {
  const p=batch.progress;
  for (const row of p.rows) {
    if (row.status==="pending") Object.assign(row,{status:"skipped",reason:error?.code??state});
    else if (liveRows.has(row.status)) Object.assign(row,{status:"interrupted",reason:error?.code??state});
  }
  if (error) p.error=error;
  p.state=state??summarizeRows(p.rows);
  delete p.current_case_id;
  p.finished_at=now();
  saveProgress(batch);
  fs.rmSync(path.join(checked(batch.dir),".aw-inputs"),{recursive:true,force:true});
}
