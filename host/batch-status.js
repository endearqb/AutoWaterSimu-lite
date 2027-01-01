import { randomUUID } from "node:crypto";
import { Fault } from "../shared/fault.js";
import { batchLimits as limits } from "../shared/batch-schema.js";
import { finishedBatches, finishedReviews, liveRows } from "./batch-files.js";
import { contentHash } from "./batch-table.js";

export const kind="simulation_batch";
export const terminal=batch=>(batch.accepted?finishedBatches:finishedReviews).has(batch.progress.state);
export function matches(plan,row,{name,labels}) {
  if (name && ![plan.name,row.name,row.case_id].some(s=>s?.toLowerCase().includes(name.toLowerCase()))) return false;
  return !labels || Object.entries(labels).every(([k,v])=>row.labels?.[plan.label_keys?.indexOf(k)]===v);
}
export function selectionIndices(plan,args) {
  if (args.case_ids) for (const id of args.case_ids)
    if (!plan.rows.some(r=>r.case_id===id)) throw new Fault("INVALID_INPUT",422,"批次中没有该工况",{case_id:id});
  return plan.rows.flatMap((r,i)=>(!args.case_ids || args.case_ids.includes(r.case_id)) && matches(plan,r,args)?[i]:[]);
}
export function stateReceipt(batch,full=false) {
  const {manifest:m,progress:p,accepted=false}=batch;
  const total=m.plan?.rows.length??m.total, counts={};
  for (const row of p.rows) counts[row.status]=(counts[row.status]??0)+1;
  const elapsed_ms=Math.max(0,(Date.parse(p.finished_at)||Date.now())-Date.parse(p.accepted_at??m.created_at));
  const done=terminal(batch), waiting=["prepared","awaiting_user"].includes(p.state);
  const completed=p.rows.filter(r=>!liveRows.has(r.status) && r.status!=="skipped").length;
  const suggested=done || waiting?null:completed?Math.max(5,Math.min(600,Math.ceil(elapsed_ms/1000/completed*(total-completed)))):30;
  const next=done?accepted?"read_results":p.state==="check_failed"?"read_errors":"none":
    p.state==="prepared"?"run_with_digest":p.state==="awaiting_user"?"wait_for_user":"check_status";
  const err=p.error??batch.errors?.[0]??p.rows.find(r=>r.error)?.error;
  const source=m.source && {sim_batch_id:m.source.sim_batch_id,baseline:m.source.baseline,base:m.source.base,
    compute_changed:m.source.compute_changed,changed_cells:m.source.changes.length,time_limit_sec:m.source.time_limit_sec};
  const receipt={kind,sim_batch_id:m.sim_batch_id,project_id:m.project_id,state:p.state,accepted,terminal:done,
    total,counts,current_case_id:p.current_case_id??null,sequence:p.sequence,elapsed_ms,next_action:next,
    suggested_check_after_s:suggested,created_at:m.created_at,...(m.plan?.name && {name:m.plan.name}),
    ...(m.base && {base:m.base}),...(m.plan_sha256 && {plan_sha256:m.plan_sha256}),
    ...(waiting && {expires_at:m.expires_at}),...(err && {first_error:err}),
    ...(!accepted && {checked_rows:batch.checked??0,error_count:batch.errors?.length??0}),
    ...(accepted && {accepted_rows:total}),
    ...(source && {source,current:m.current})};
  if (full || waiting) Object.assign(receipt,{budget:m.budget,column_summary:m.column_summary,
    engine:m.engine,worker_version:m.worker_version});
  if (p.state==="check_failed") {
    receipt.errors=batch.errors.slice(0,3);
    receipt.report_expires_at=batch.reportExpiry;
    receipt.truncated=batch.errors.length>receipt.errors.length;
    // A single joint validation failure can name all 32 columns. Keep
    // diagnostics pageable even when the inline preview no longer fits.
    while (receipt.errors.length && bytes(receipt)>limits.page) {
      receipt.errors.pop();
      receipt.truncated=true;
    }
    if (bytes(receipt)>limits.page) {
      const {column_ids:_ids,...summary}=receipt.first_error;
      receipt.first_error=summary;
    }
  }
  // Avoid undefined in strict DSH output validation.
  return Object.fromEntries(Object.entries(receipt).filter(([,v])=>v!==undefined));
}

export function listItem(batch) {
  const {sim_batch_id,created_at,name,base,state,counts,total,accepted,terminal}=stateReceipt(batch);
  return {kind,sim_batch_id,created_at,name:name??"",revision:base?.revision??null,state,counts,total,accepted,terminal};
}

export function caseRows(batch,args) {
  const {manifest:m,progress:p}=batch;
  if (!m.plan) return args.detail==="errors"?batch.errors:[];
  const indices=selectionIndices(m.plan,args);
  if (args.detail==="errors" && !batch.accepted) {
    if (batch.reportExpiry && batch.reportExpiry<=Date.now()) throw new Fault("INTENT_EXPIRED",409,"预检报告已过期");
    const ids=new Set(indices.map(i=>m.plan.rows[i].case_id));
    return batch.errors.filter(e=>!e.case_id || ids.has(e.case_id));
  }
  return indices.flatMap(i=>{
    const row=m.plan.rows[i],state=p.rows[i],spec=m.inputs?.[i];
    if (args.detail==="errors" && !state?.error && !state?.reason) return [];
    return [{case_id:row.case_id,name:row.name??"",labels:Object.fromEntries((m.plan.label_keys??[]).map((k,j)=>[k,row.labels?.[j]??""])),
      execution_status:state?.status??"pending",run_id:state?.run_id??null,
      ...(state?.run_id && spec && {job_sha256:spec.job_sha256,model_sha256:spec.model_sha256,
        effective_input_sha256:spec.effective_input_sha256,solver_method:spec.solver_method}),
      ...(state?.elapsed_ms!==undefined && {elapsed_ms:state.elapsed_ms}),
      ...(state?.reason && {reason:state.reason}),...(state?.error && {error:state.error})}];
  });
}

export const stale=()=>new Fault("STALE_REFERENCE",409,"页码或证据已变更，请去掉 cursor 重新查询");
const tooLarge=()=>new Fault("RESULT_TOO_LARGE",422,"列头与单行超过 32 KiB，请缩小节点、组分或指标范围");
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
export class Pages {
  cache=new Map();
  async get(owner,args,create,signal) {
    const {cursor,...query}=args;
    const hash=contentHash([owner,query]);
    for (const [id,item] of this.cache) if (item.expires<=Date.now()) this.cache.delete(id);
    const cached=cursor && this.cache.get(cursor);
    if (cursor && (!cached || cached.hash!==hash)) throw stale();
    const snapshot=cached?.snapshot??await create();
    const {head,items,read=x=>x,verify,summary}=snapshot;
    const start=cached?.offset??0, max=args.limit??(args.sim_batch_id?50:20);
    const rows=[],token=randomUUID();
    const page=()=>({...head,rows,returned_rows:rows.length,total_rows:items.length,
      truncated:start+rows.length<items.length,next_cursor:start+rows.length<items.length?token:null,
      ...summary?.(rows)});
    if (verify) verify();
    let next;
    for (const item of items.slice(start,start+max)) {
      const value=!rows.length && cached?.next ? cached.next : await read(item,signal);
      rows.push(value);
      if (bytes(page())>limits.page) {
        rows.pop();
        if (!rows.length) throw tooLarge();
        // The boundary row has already passed evidence checks. Keep at most
        // one bounded row per cursor, and recheck the snapshot before reuse.
        if (bytes(value)<=limits.page) next=value;
        break;
      }
    }
    const result=page();
    if (bytes(result)>limits.page) throw tooLarge();
    if (verify) verify();
    if (result.truncated) {
      this.cache.set(token,{hash,snapshot,next,offset:start+rows.length,expires:cached?.expires??Date.now()+limits.ttl});
      while (this.cache.size>64) this.cache.delete(this.cache.keys().next().value);
    }
    return result;
  }
}
