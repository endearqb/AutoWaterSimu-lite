import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { Fault } from "../shared/fault.js";
import { batchLimits as limits } from "../shared/batch-schema.js";
import { writeJson } from "./json-file.js";
import { checked, readJSON, uuid } from "./run-files.js";
import { columnSummary, contentHash, validateBatch } from "./batch-table.js";
import { baseIdentity, liveRows, finishedReviews, listIds, loadBatch, now, readInput, validatePlanFiles } from "./batch-files.js";
import { checkTable, issue, runtimeId } from "./batch-preflight.js";
import { accept, recoverBatch } from "./batch-runner.js";
import { ensureFree, SlotBusy } from "./compute-slot.js";
import { resultSnapshot } from "./batch-results.js";
import { caseRows, kind, listItem, matches, Pages, stateReceipt, terminal } from "./batch-status.js";

const changed=()=>new Fault("PROJECT_CHANGED",409,"项目或授权范围已改变，请重新核对当前项目");
const stale=batch=>new Fault("STALE_REFERENCE",409,"操作阶段已变化，请重新核对批次状态",{state:batch.progress.state});
const conflict=()=>new Fault("REQUEST_CONFLICT",409,"该请求编号已用于不同内容");
const expired=()=>new Fault("INTENT_EXPIRED",409,"批次预检已失效，请使用新的请求编号重新预检");
const reviewable=b=>!b.accepted && ["prepared","awaiting_user"].includes(b.progress.state);

function timeout(batch,ms) {
  return new Promise(resolve=>{
    batch.reply=setTimeout(()=>{batch.detached=true;resolve(stateReceipt(batch,true));},ms);
    batch.reply.unref();
  });
}

// A panel decision, replacement or shutdown can finish the review while
// the tool is still waiting on a host prompt. Never keep the slot or the
// caller waiting for a prompt that can no longer authorize this manifest.
async function waitDecision(batch,context) {
  const signal=AbortSignal.any([batch.controller.signal,batch.prompt.signal]);
  if (signal.aborted || context.signal?.aborted) return;
  const stop=Promise.withResolvers();
  const aborted=()=>stop.resolve();
  signal.addEventListener("abort",aborted,{once:true});
  context.signal?.addEventListener("abort",aborted,{once:true});
  try {
    return await Promise.race([stop.promise,context.approve(batch.manifest,signal)]);
  } finally {
    signal.removeEventListener("abort",aborted);
    context.signal?.removeEventListener("abort",aborted);
  }
}

// Only the execution journal is durable. A request record is not permission.
// Losing the process before the atomic rename makes the old intent unusable.
function requestFile(project,args) {
  const dir=path.join(project,".aw-batch-requests");
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return path.join(checked(dir),args.action+"-"+args.request_id+".json");
}

export class Batches {
  reviews=new Map();
  pending=new Map();
  inflight=new Map();
  expiredReports=new Map();
  pages=new Pages();
  constructor(runs) {
    this.runs=runs;
    this.projects=runs.projects;
    this.projects.revokeBatch=entry=>this.revoke(entry);
    this.projects.assertBatchIdle=entry=>{
      if (this.active(entry)) throw new Fault("RUN_ACTIVE",409,"计算批次尚未结束，请等待或先停止整批");
    };
    // Follow only consecutive rename commits witnessed by this host. Never
    // advance the sealed manifest, an unconsumed review or a lost binding.
    this.projects.batchRenamed=(entry,{active,generation})=>{
      const batch=this.active(entry)?.batch;
      if (!batch?.accepted) return;
      const m=batch.manifest;
      if (m.owner===entry.sessionId && m.project_id===active && (batch.dispatchGeneration??m.generation)+1===generation)
        batch.dispatchGeneration=generation;
    };
  }
  active(entry) {
    const slot=this.runs.active;
    return slot?.batch && slot.entry.projectId===entry.projectId ? slot : null;
  }
  reading=0;
  async results(entry,args,owner,signal) {
    const batch=this.read(entry,args.project_id,args.sim_batch_id);
    this.reading++;
    try {return await this.pages.get(owner,args,()=>resultSnapshot(this.runs,batch,args),signal);}
    finally {this.reading--;}
  }
  busy(entry) {
    return !!this.active(entry) || [...this.reviews.values()].some(b=>b.manifest.owner===entry.sessionId &&
      !terminal(b) && (!b.manifest.expires_at || b.manifest.expires_at>Date.now()));
  }
  scope(entry,modelId,context={}) {
    if (this.runs.shutdown.signal.aborted) throw new Fault("HOST_STOPPING",503);
    if (context.assertAccess) context.assertAccess();
    else {
      const current=this.projects.session(entry.sessionId,entry.projectId);
      if (entry.capabilityHash!==current.capabilityHash) throw changed();
    }
    const c=this.projects.catalog(entry);
    if (c.active!==modelId) throw changed();
    return c.generation;
  }
  project(entry,modelId) {return path.dirname(this.projects.file(entry,modelId));}
  read(entry,modelId,id) {
    const b=this.reviews.get(id);
    if (b && b.manifest.owner===entry.sessionId && b.manifest.project_id===modelId && b.workspace===entry.projectId) {
      if (reviewable(b) && Date.now()>=b.manifest.expires_at) this.end(b,"expired");
      if (b.reportExpiry && b.reportExpiry<=Date.now()) {
        this.forget(b);
        throw expired();
      }
      return b;
    }
    const old=this.expiredReports.get(id);
    if (old && old.owner===entry.sessionId && old.workspace===entry.projectId && old.modelId===modelId) throw expired();
    return loadBatch(this.project(entry,modelId),id,entry,modelId);
  }
  forget(batch) {
    const {manifest:m}=batch;
    clearTimeout(batch.expiry);
    this.reviews.delete(m.sim_batch_id);
    this.expiredReports.set(m.sim_batch_id,{owner:m.owner,workspace:batch.workspace,modelId:m.project_id});
    if (this.expiredReports.size>512) this.expiredReports.delete(this.expiredReports.keys().next().value);
  }
  panel(entry) {
    const modelId=this.projects.catalog(entry).active;
    const batches=[];
    const add=b=>{
      const {manifest:m,progress:p}=b;
      if (m.owner!==entry.sessionId || m.project_id!==modelId) return;
      const {checked_rows,elapsed_ms,current_case_id,first_error}=stateReceipt(b);
      const ended=p.rows.filter(r=>!liveRows.has(r.status) && r.status!=="skipped");
      const spent=ended.reduce((n,r)=>n+(r.elapsed_ms??0),0);
      const remaining_ms=ended.length && p.state==="running" ?
        Math.max(0,Math.round(spent / ended.length * m.total - elapsed_ms)) : undefined;
      batches.push({...listItem(b),sequence:p.sequence,checked_rows,elapsed_ms,remaining_ms,current_case_id,first_error});
    };
    for (const b of this.reviews.values())
      if (!b.accepted && b.workspace===entry.projectId && !terminal(b)) add(this.read(entry,modelId,b.manifest.sim_batch_id));
    const active=this.active(entry)?.batch;
    if (active?.accepted) add(active);
    return batches;
  }
  list(entry,modelId,query={}) {
    const project=this.project(entry,modelId), list=[];
    for (const id of listIds(project)) {
      try {list.push(loadBatch(project,id,entry,modelId));}
      catch (e) {if (e.code!=="BATCH_NOT_FOUND") list.push({damaged:id});}
    }
    for (const b of this.reviews.values()) if (b.manifest.owner===entry.sessionId && b.project===project && !b.accepted) {
      if (b.reportExpiry && b.reportExpiry<=Date.now()) this.forget(b);
      else list.push(this.read(entry,modelId,b.manifest.sim_batch_id));
    }
    return list.flatMap(b=>{
      if (b.damaged) return query.name || query.labels?[]:[{kind,sim_batch_id:b.damaged,state:"unavailable",
        created_at:"",error:"ARTIFACT_INVALID"}];
      const {plan}=b.manifest;
      if ((query.name || query.labels) && !plan?.rows.some(r=>matches(plan,r,query))) return [];
      return [listItem(b)];
    }).sort((a,b)=>b.created_at.localeCompare(a.created_at)||a.sim_batch_id.localeCompare(b.sim_batch_id));
  }
  status(entry,args,owner) {
    if (!args.sim_batch_id) return this.pages.get(owner,args,()=>{
      const items=this.list(entry,args.project_id,args);
      return {head:{kind,snapshot_sequence:Date.now()},items};
    });
    const b=this.read(entry,args.project_id,args.sim_batch_id);
    if (!args.detail) return stateReceipt(b);
    return this.pages.get(owner,args,()=>({
      head:{kind,sim_batch_id:args.sim_batch_id,state:b.progress.state,snapshot_sequence:b.progress.sequence},
      items:caseRows(b,args),
    }));
  }
  async call(entry,args,context={}) {
    validateBatch(args);
    const {project_id,action}=args;
    const generation=this.scope(entry,project_id,context);
    const scope=[entry.sessionId,entry.projectId,project_id,generation,context.identity];
    let receipt;
    if (action==="status") receipt=await this.status(entry,args,scope);
    else if (action==="results") receipt=await this.results(entry,args,scope,context.signal);
    else receipt=await this.command(entry,args,context,generation);
    if (this.scope(entry,project_id,context)!==generation) throw changed();
    return receipt;
  }
  async command(entry,args,context,generation) {
    const project=this.project(entry,args.project_id), file=requestFile(project,args);
    const hash=contentHash([entry.sessionId,entry.projectId,context.identity,args]);
    const prior=this.inflight.get(file);
    if (prior) {
      if (prior.hash!==hash) throw conflict();
      return prior.promise;
    }
    if (fs.existsSync(file)) {
      const saved=readJSON(file);
      if (saved.hash!==hash) throw conflict();
      try {return stateReceipt(this.read(entry,args.project_id,saved.sim_batch_id),true);}
      catch (e) {if (e.code==="BATCH_NOT_FOUND") throw expired(); throw e;}
    }
    const id=args.sim_batch_id??randomUUID();
    const remember=()=>writeJson(file,{hash,sim_batch_id:id});
    const perform=async()=>{
      if (context.signal?.aborted) throw new Fault("REQUEST_CANCELLED",409);
      if (this.scope(entry,args.project_id,context)!==generation) throw changed();
      if (args.sim_batch_id) {
        const batch=this.read(entry,args.project_id,id);
        if (args.action==="cancel") {
          const value=this.cancel(batch,args);
          remember();
          return value;
        }
        if (args.plan_sha256!==batch.manifest.plan_sha256) throw stale(batch);
        if (batch.accepted) {
          remember();
          return stateReceipt(batch,true);
        }
        if (!reviewable(batch)) {
          if (batch.progress.state==="expired") throw expired();
          throw stale(batch);
        }
        if (batch.context.identity!==context.identity) throw changed();
        remember();
        if (batch.authorizing) return batch.authorizing;
        return this.authorize(entry,batch,context);
      }
      if (args.expected_generation!==generation) throw changed();
      if (this.runs.pendingRecovery.has(entry.projectId)) throw new Fault("RECOVERY_PENDING",409);
      if (args.action==="run") ensureFree(this.runs);
      const model=this.projects.current(entry,args.project_id,args.expected_revision);
      // A failed transcription check is not a preflight. Do not replace an
      // earlier intent, allocate a review, or even start the validator.
      if (args.plan?.input_checks) columnSummary(args.plan);
      context.beforeCheck?.(model);
      const batch=this.newCheck(entry,context,id,project,model,args,generation);
      try {remember();}
      catch (e) {
        if (this.runs.issuing.get(entry.sessionId)===batch.ticket) this.runs.issuing.delete(entry.sessionId);
        this.reviews.delete(id);
        throw e;
      }
      return this.prepare(entry,context,args,batch,model);
    };
    const promise=Promise.resolve().then(perform);
    this.inflight.set(file,{hash,promise});
    try {return await promise;} finally {this.inflight.delete(file);}
  }
  newCheck(entry,context,id,project,model,args,generation) {
    const owner=entry.sessionId;
    const automatic=this.projects.applyMode(entry)==="full_auto";
    const batch={project,workspace:entry.projectId,dir:path.join(project,".aw-batch-"+id),checked:0,errors:[],
      manifest:{version:1,kind,sim_batch_id:id,project_id:model.project_id,owner,generation,
        created_at:now(),project_name:model.editor.name,total:args.plan?.rows.length??args.case_ids.length,
      ...(args.plan && {plan:args.plan})},
      progress:{state:"checking",sequence:1,rows:[]},controller:new AbortController(),
      automatic,epoch:this.projects.authorizationRevision(entry),context};
    const ticket={controller:batch.controller,replace:()=>this.end(batch,"replaced")};
    this.runs.cancelIssuing(owner);
    this.runs.issuing.set(owner,ticket);
    batch.ticket=ticket;
    this.reviews.set(id,batch);
    return batch;
  }
  assertCurrent(entry,batch,dispatch=false) {
    const {manifest:m}=batch;
    const generation=dispatch ? batch.dispatchGeneration??m.generation : m.generation;
    if (this.scope(entry,m.project_id,batch.context)!==generation) throw changed();
    if (!dispatch) {
      const current=baseIdentity(this.projects.read(entry));
      if (m.current.compute_revision!==current.compute_revision || m.current.compute_sha256!==current.compute_sha256)
        throw new Fault("REVISION_CONFLICT",409,"计算基准已经更改，请重新预检");
      if (m.environment!==runtimeId(this.runs)) throw new Fault("ENV_NOT_READY",409,"计算组件已变更");
      if (Date.now()>=m.expires_at) throw expired();
    }
    if (batch.automatic && (this.projects.applyMode(entry)!=="full_auto" ||
      this.projects.authorizationRevision(entry)!==batch.epoch))
      throw new Fault("AUTHORIZATION_ENDED",409,"全自动授权已失效，请重新预检并审阅");
  }
  async prepare(entry,context,args,batch,model) {
    const {owner}=batch.manifest;
    const abandon=()=>{
      if (!batch.detached && batch.progress.state==="checking") this.end(batch,"cancelled");
    };
    context.signal?.addEventListener("abort",abandon,{once:true});
    const check=async()=>{
      try {
        await checkTable(this.runs,entry,batch,args,model);
        if (batch.controller.signal.aborted) return stateReceipt(batch);
        if (batch.errors.length) return this.end(batch,"check_failed");
        if (this.runs.issuing.get(owner)!==batch.ticket) return this.end(batch,"replaced");
        this.assertCurrent(entry,batch);
        this.replace(owner);
        this.runs.replaceIntent(owner);
        batch.progress.state="prepared";
        batch.progress.sequence++;
        this.pending.set(owner,batch);
        batch.expiry=setTimeout(()=>this.end(batch,"expired"),Math.max(1,batch.manifest.expires_at-Date.now()));
        batch.expiry.unref();
      } catch (e) {
        if (batch.controller.signal.aborted) return stateReceipt(batch);
        if (e.code==="EXIT_UNCONFIRMED") batch.errors.unshift(issue(e));
        else batch.errors.push(issue(e));
        return this.end(batch,["AUTHORIZATION_ENDED","PROJECT_CHANGED","REVISION_CONFLICT"].includes(e.code)?"stale":"check_failed");
      } finally {
        context.signal?.removeEventListener("abort",abandon);
        clearTimeout(batch.reply);
        if (this.runs.issuing.get(owner)===batch.ticket) this.runs.issuing.delete(owner);
      }
      if (args.action==="prepare" || (batch.detached && context.approve && !batch.automatic)) return stateReceipt(batch,true);
      return this.authorize(entry,batch,context);
    };
    const early=timeout(batch,context.checkMs??8000);
    const work=check();
    this.runs.pending.add(work);
    work.then(()=>this.runs.pending.delete(work),()=>this.runs.pending.delete(work));
    return Promise.race([early,work]);
  }
  startFailure(batch,error) {
    if (batch.accepted || terminal(batch)) return error;
    const {owner,sim_batch_id,plan_sha256}=batch.manifest;
    if (error instanceof SlotBusy && reviewable(batch) && this.pending.get(owner)===batch) {
      // Keep the original expiry and frozen files. The old approval (even
      // a pending DSH prompt racing a panel submission) cannot be reused.
      batch.progress.state="prepared";
      batch.progress.sequence++;
      batch.prompt?.abort();
      delete batch.waitingTool;
      return new Fault("BUSY",409,"运行槽正忙，预检单已保留。请在原有效期内重新申请运行。所需批准须重新确认。",
        {state:"prepared",reason_code:"batch_prepared",sim_batch_id,plan_sha256});
    }
    this.end(batch,error.code==="INTENT_EXPIRED"?"expired":"stale");
    return error;
  }
  authorize(entry,batch,context) {
    if (batch.authorizing) return batch.authorizing;
    const start=async()=>{
      try {
        this.assertCurrent(entry,batch);
        ensureFree(this.runs);
        if (batch.automatic) return this.consume(entry,batch,context);
        batch.progress.state="awaiting_user";
        batch.progress.sequence++;
        if (!context.approve) return stateReceipt(batch,true);
        batch.waitingTool=context.toolCall;
        batch.prompt=new AbortController();
        const answer=await waitDecision(batch,context);
        if (batch.accepted || terminal(batch) || batch.prompt.signal.aborted) return stateReceipt(batch,true);
        if (context.signal?.aborted) return this.end(batch,"cancelled");
        if (answer!=="allowed-once") return this.end(batch,"rejected");
        return this.consume(entry,batch,context);
      } catch (e) {
        if (batch.accepted || terminal(batch) || batch.prompt?.signal.aborted) return stateReceipt(batch,true);
        throw this.startFailure(batch,e);
      }
    };
    const operation=start().finally(()=>{
      delete batch.authorizing;
      delete batch.prompt;
      delete batch.waitingTool;
    });
    batch.authorizing=operation;
    return operation;
  }
  async consume(entry,batch,context) {
    if (batch.consuming) return batch.consuming;
    const run=async()=>{
      try {
        this.assertCurrent(entry,batch);
        ensureFree(this.runs);
        const {manifest:m}=batch;
        validatePlanFiles(batch);
        for (const [i] of m.inputs.entries()) {
          if (batch.controller.signal.aborted) throw stale(batch);
          readInput(batch,i);
          if (i%4===3) await yieldToHost();
        }
        if (!reviewable(batch) || this.pending.get(m.owner)!==batch) throw stale(batch);
        this.assertCurrent(entry,batch);
        accept(this.runs,batch,entry,context.toolCall??batch.waitingTool,()=>this.assertCurrent(entry,batch,true));
        this.pending.delete(m.owner);
        clearTimeout(batch.expiry);
        this.reviews.delete(m.sim_batch_id);
        batch.controller.abort();
        return stateReceipt(batch,true);
      } catch (e) {
        throw this.startFailure(batch,e);
      }
    };
    batch.consuming=run().finally(()=>{delete batch.consuming;});
    return batch.consuming;
  }
  async decide(entry,{sim_batch_id,plan_sha256},decision) {
    const project=this.projects.catalog(entry).active;
    const batch=this.read(entry,project,sim_batch_id);
    if (batch.manifest.plan_sha256!==plan_sha256 || !reviewable(batch)) throw stale(batch);
    this.assertCurrent(entry,batch);
    if (decision==="reject") return this.end(batch,"rejected");
    if (decision!=="approve") throw new Fault("INVALID_INPUT",422);
    return this.consume(entry,batch,{});
  }
  cancel(batch,args) {
    const {target}=args, p=batch.progress;
    if (target==="execution") {
      if (!batch.accepted) throw stale(batch);
      if (terminal(batch)) return stateReceipt(batch);
      const slot=this.runs.active;
      if (slot?.batch?.manifest.sim_batch_id!==args.sim_batch_id) throw stale(batch);
      slot.stop();
      return stateReceipt(slot.batch);
    }
    if (batch.accepted || (target==="review" && batch.manifest.plan_sha256!==args.plan_sha256)) throw stale(batch);
    if (p.state==="cancelled" && batch.target===target) return stateReceipt(batch);
    if (target==="check"?p.state!=="checking":!reviewable(batch)) throw stale(batch);
    batch.target=target;
    return this.end(batch,"cancelled");
  }
  end(batch,state) {
    if (batch.accepted || finishedReviews.has(batch.progress.state)) return stateReceipt(batch);
    const {owner}=batch.manifest;
    batch.progress.state=state;
    batch.progress.sequence++;
    batch.progress.finished_at=now();
    if (this.pending.get(owner)===batch) this.pending.delete(owner);
    batch.controller.abort();
    clearTimeout(batch.expiry);
    fs.rmSync(batch.dir,{recursive:true,force:true});
    batch.reportExpiry=Date.now()+limits.ttl;
    // Keep the failed rows and diagnostics for their full reporting window,
    // without retaining host callbacks or each row's staged job metadata.
    delete batch.context;
    if (this.runs.issuing.get(owner)===batch.ticket) this.runs.issuing.delete(owner);
    delete batch.ticket;
    const {targets:_targets,inputs:_inputs,...summary}=batch.manifest;
    batch.manifest=summary;
    batch.expiry=setTimeout(()=>this.forget(batch),limits.ttl);
    batch.expiry.unref();
    return stateReceipt(batch,true);
  }
  replace(owner) {
    const old=this.pending.get(owner);
    if (old) this.end(old,"replaced");
  }
  revoke(entry) {
    for (const b of this.reviews.values()) if (b.manifest.owner===entry.sessionId && !terminal(b)) this.end(b,"stale");
  }
  recover(entry,modelId,dir) {
    for (const name of fs.readdirSync(checked(dir))) {
      if (name.startsWith(".aw-batch-") && uuid.test(name.slice(10))) {
        const stage=path.join(dir,name);
        if (![...this.reviews.values()].some(b=>b.dir===stage)) fs.rmSync(checked(stage),{recursive:true,force:true});
      }
    }
    for (const id of listIds(dir)) {
      if (this.runs.active?.batch?.manifest.sim_batch_id===id) continue;
      try {recoverBatch(loadBatch(dir,id,entry,modelId));}
      catch (e) {if (!(e instanceof Fault)) throw e;}
    }
  }
  close() {
    for (const b of this.reviews.values()) {
      this.end(b,"stale");
      clearTimeout(b.expiry);
    }
    this.reviews.clear();
    this.expiredReports.clear();
    this.pages.cache.clear();
  }
}
