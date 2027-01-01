import fs from "node:fs";
import path from "node:path";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { Fault } from "../shared/fault.js";
import { ensureFree, isolationAdvice } from "./compute-slot.js";
import { checked, failureDetails } from "./run-files.js";
import { checkRecoveryRecord, completeBatch, finishedBatches, insist, liveRows, member, now, publishBatch, readInput, saveProgress, summarizeRows } from "./batch-files.js";
import { stateReceipt } from "./batch-status.js";
import { checkSpace, issue, runtimeId } from "./batch-preflight.js";

function ensureEnvironment(runs,batch) {
  if (runtimeId(runs)!==batch.manifest.environment)
    throw new Fault("ENV_NOT_READY",409,"计算环境已变更，请重新预检");
}
function finishRow(row,dir,r) {
  const status=r.status;
  const error=status==="failed" || status==="interrupted" ? failureDetails(dir,r).error : null;
  if (["timed_out","cancelled","interrupted"].includes(status)) row.reason="RUN_"+status.toUpperCase();
  Object.assign(row,{status,elapsed_ms:Math.max(0,Date.parse(r.finished_at)-Date.parse(r.created_at)),
    ...(error && {error:{code:error.code,message:error.message,case_id:row.case_id}}),
    ...(r.result_sha256 && {result_sha256:r.result_sha256})});
}
function outcome(batch) {
  const {state,counts,sim_batch_id}=stateReceipt(batch);
  return {status:state==="succeeded"?"completed":state==="cancelled"?"killed":"failed",
    detail:"aw_batch "+sim_batch_id+" · "+state+" · "+JSON.stringify(counts)};
}

export function recoverBatch(batch) {
  const p=batch.progress;
  if (finishedBatches.has(p.state)) {
    fs.rmSync(path.join(checked(batch.dir),".aw-inputs"),{recursive:true,force:true});
    return;
  }
  // Runs.recoverEntry has already reconciled persisted exit receipts. A
  // missing directory is proof of non-publication only while preparing.
  let damaged;
  for (const [i,row] of p.rows.entries()) {
    if (!liveRows.has(row.status) || !row.run_id) continue;
    const dir=path.join(batch.project,"runs",row.run_id);
    if (row.status==="preparing" && !fs.lstatSync(dir,{throwIfNoEntry:false})) {
      delete row.run_id;
      row.status="pending";
      continue;
    }
    try {
      const {r}=member(batch,i);
      insist(!liveRows.has(r.status));
      checkRecoveryRecord(r);
      finishRow(row,dir,r);
    } catch (error) {
      // The manifest and progress were verified separately. Keep their
      // identity, never copy fields from an untrusted or foreign record.
      if (!["ARTIFACT_INVALID","RUN_NOT_FOUND","ENOENT","ENOTDIR","ELOOP"].includes(error.code)) throw error;
      damaged={code:"ARTIFACT_INVALID",case_id:row.case_id,message:"运行记录缺失或损坏，已中断该工况。请核对原始备份。"};
      Object.assign(row,{status:"interrupted",reason:damaged.code,error:damaged});
    }
  }
  const incomplete=p.rows.some(r=>liveRows.has(r.status) || r.status==="interrupted");
  const settled=p.rows.every(r=>["succeeded","failed","timed_out"].includes(r.status));
  const state=settled?summarizeRows(p.rows):p.stop_reason??(incomplete?"interrupted":summarizeRows(p.rows));
  if (damaged) p.error??=damaged;
  completeBatch(batch,state,incomplete && !p.stop_reason && !damaged?{code:"HOST_RESTARTED",message:"宿主重启，未自动续跑"}:undefined);
}

function stop(batch,slot,reason) {
  const p=batch.progress;
  if (finishedBatches.has(p.state) || slot.reason || p.rows.every(r=>!liveRows.has(r.status))) return;
  slot.reason=reason;
  p.state="stopping";
  p.stop_reason=reason;
  const current=p.rows.find(r=>r.status==="running");
  if (current) current.status="stopping";
  try {saveProgress(batch);}
  catch (e) {slot.failure="STORAGE_ERROR";throw e;}
  finally {slot.child?.stop(reason==="interrupted"?"interrupted":"cancelled");}
}

async function dispatch(runs,batch,entry,slot,handle,checkGrant) {
  const {manifest:m,progress:p}=batch;
  try {
    // Defer the first dispatch until registration has returned successfully.
    for (const [i,row] of p.rows.entries()) {
      await yieldToHost();
      if (slot.reason || slot.failure || slot.registrationFailed) break;
      if (runs.quarantined) {slot.failure="EXIT_UNCONFIRMED";break;}
      try {checkGrant();}
      catch {
        slot.reason="interrupted";
        p.stop_reason="interrupted";
        p.error={code:"AUTHORIZATION_ENDED",message:"项目绑定或本次计算授权已失效"};
        break;
      }
      ensureEnvironment(runs,batch);
      const input=readInput(batch,i);
      p.state="running";
      p.current_case_id=row.case_id;
      row.status="preparing";
      row.run_id=input.review.run_id;
      let run;
      try {
        saveProgress(batch);
        run=runs.publishRun(entry,input,input.model,{sim_batch_id:m.sim_batch_id,case_id:row.case_id,
          effective_input_sha256:m.inputs[i].effective_input_sha256});
      } catch (e) {
        if (!fs.existsSync(path.join(batch.project,"runs",row.run_id))) {
          row.status="pending";
          delete row.run_id;
        }
        throw e;
      }
      row.status="running";
      saveProgress(batch);
      const task=runs.execute(run.dir,run.r,handle,slot);
      await task.done;
      slot.child=null;
      const {dir,r}=member(batch,i);
      finishRow(row,dir,r);
      delete p.current_case_id;
      saveProgress(batch);
      if (slot.failure || slot.reason) break;
    }
    if (slot.registrationFailed) return outcome(batch);
    if (slot.failure) completeBatch(batch,"failed",{code:slot.failure,
      message:runs.quarantined?isolationAdvice:"环境、存储或进程状态异常，已停止派发"});
    else completeBatch(batch,slot.reason);
  } catch (e) {
    // Directory publication and a child's terminal write can fail on
    // opposite sides of the dispatch boundary. Reconcile any published
    // receipt now, without turning a reserved identity into a run.
    const i=p.rows.findIndex(r=>r.run_id && liveRows.has(r.status));
    if (i>=0) {
      try {
        const {dir}=member(batch,i);
        runs.recoverRun(dir,m.owner,m.project_id,"STORAGE_ERROR");
        finishRow(p.rows[i],dir,member(batch,i).r);
      } catch {runs.quarantined=true;}
    }
    if (slot.child) runs.quarantined=true;
    // Fail closed. If the terminal write itself fails, startup reconciliation
    // owns the persisted prefix. Do not admit a second task into this process.
    const failure=issue(e);
    if (runs.quarantined) failure.message=isolationAdvice;
    try {completeBatch(batch,"failed",failure);}
    catch {runs.quarantined=true;}
  } finally {
    if (runs.active===slot) runs.active=null;
  }
  return outcome(batch);
}

export function accept(runs,batch,entry,toolCall,checkGrant) {
  ensureFree(runs);
  ensureEnvironment(runs,batch);
  checkSpace(batch.dir,batch.manifest.budget);
  checkGrant();
  const {manifest:m,progress:p}=batch;
  Object.assign(p,{version:1,state:"starting",plan_sha256:m.plan_sha256,sim_batch_id:m.sim_batch_id,
    accepted_at:now(),rows:m.plan.rows.map(({case_id})=>({case_id,status:"pending"}))});
  const slot={batch,entry,stop:(reason="cancelled")=>stop(batch,slot,reason)};
  runs.active=slot;
  try {
    publishBatch(batch);
    slot.registering=true;
    runs.ctx.jobs.start({
      kind:"aw-sim",owner:entry.sessionId,label:(m.plan.name??"工况批次")+" · "+p.rows.length,
      ...(toolCall && {toolCall}),
      run(handle) {
        slot.done=dispatch(runs,batch,entry,slot,handle,checkGrant);
        return {cancel:()=>slot.stop(),done:slot.done};
      },
    });
    if (!slot.done) throw new Fault("JOB_CONTROL_UNAVAILABLE",503);
  } catch (err) {
    slot.registrationFailed=true;
    const published=batch.accepted;
    try {
      if (!batch.accepted) throw err;
      completeBatch(batch,"failed",{code:err.code && !slot.registering?
        "STORAGE_ERROR":"JOB_CONTROL_UNAVAILABLE",message:"批次未能启动，所有工况均未派发"});
    } catch (failure) {
      if (published) runs.quarantined=true;
      throw failure;
    } finally {
      if (runs.active===slot) runs.active=null;
    }
  }
}
