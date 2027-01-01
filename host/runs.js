import { Batches } from "./batches.js";
import { ensureFree } from "./compute-slot.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { computeDigest, digest, Fault, writeJson } from "./projects.js";
import { computeRevision, requireOpenLoop } from "../shared/document.js";
import { appliedCandidate, validateKinetics } from "./udm.js";
import { buildJob, needsTransportChecks, solverMetadata } from "./build-job.js";
import { checkOutputBudget } from "./compile-job.js";
import { steadyEvaluation } from "./bsm1-steady-evaluation.js";
import { ResultReader } from "./result-reader.js";
import validators from "../lib/contracts.cjs";
import { bsm1ConcentrationUnit } from "./bsm1.js";
import { launchWorker, numpyCheck, workerExit, reportJSON } from "./worker.js";
import {
  checked,
  uuid,
  readJSON,
  frozenDigest,
  jsonBytes,
  saveRecord,
  continuationRecord,
  ownedRun,
  readVerified,
  verifySaved,
} from "./run-files.js";
import { BUILD } from "../shared/version.js";
import { logUnexpected } from "./log.js";
import { Scenarios, readFrozen } from "./scenarios.js";

const live = new Set(["preparing", "running", "stopping"]);
const now = () => new Date().toISOString();
const asError = (e) => ({
  code: e instanceof Fault ? e.code : "WORKER_FAILED",
  ...(e instanceof Fault && e.context && {context:e.context}),
  message: String(e.message ?? e).slice(0, 600),
});
function runRecord(dir) {
  const file = path.join(dir, "run.json");
  if (!fs.existsSync(file))
    throw new Fault("ARTIFACT_INVALID", 422, "run.json 缺失");
  const r = readJSON(file);
  if (!r || typeof r !== "object" || Array.isArray(r))
    throw new Fault("ARTIFACT_INVALID", 422, "run.json 不是运行记录");
  return r;
}
function finish(dir, r, status, error) {
  Object.assign(r, { status, finished_at: now(), ...(error ? { error } : {}) });
  saveRecord(dir, r);
}
export class Runs {
  constructor(ctx, projects) {
    this.ctx = ctx;
    this.projects = projects;
    this.intents = new Map();
    this.issuing = new Map();
    this.replaced = new Map();
    this.scenarios = new Scenarios(projects);
    this.pendingRecovery = new Set();
    this.shutdown = new AbortController();
    this.reader = new ResultReader();
    this.pending = new Set();
    this.batches = new Batches(this);
  }
  folder(entry, model) {
    if (this.pendingRecovery.has(entry.projectId)) {
      this.recoverEntry(entry);
      this.pendingRecovery.delete(entry.projectId);
    }
    return path.join(path.dirname(this.projects.file(entry, model)), "runs");
  }
  recover() {
    for (const entry of this.projects.entries()) {
      try {
        this.recoverEntry(entry);
      } catch (err) {
        if (err.code !== "WORKSPACE_UNAVAILABLE") throw err;
        this.pendingRecovery.add(entry.projectId);
      }
    }
  }
  recoverEntry(entry) {
    for (const item of this.projects.catalog(entry).items) {
      const base = path.join(path.dirname(this.projects.file(entry, item.id)), "runs");
      if (!fs.existsSync(base)) {
        this.batches.recover(entry,item.id,path.dirname(base));
        continue;
      }
      for (const id of fs
        .readdirSync(checked(base))
        .filter((v) => uuid.test(v))) {
        try {
          this.recoverRun(path.join(base, id));
        } catch (_damagedRecord) {
          // A damaged run stays on disk for inspection and reports ARTIFACT_INVALID on access.
        }
      }
      this.batches.recover(entry,item.id,path.dirname(base));
    }
  }
  recoverRun(folder) {
    const dir = checked(folder),
      r = runRecord(dir);
    if (!live.has(r.status)) return;
    if (r.status !== "stopping" && r.exit_code === 0 && r.result_sha256) {
      if (r.sim_batch_id) {
        try { r.output=verifySaved(dir,r); finish(dir,r,"succeeded"); return; } catch { /* interrupt a damaged member */ }
      } else {
      const work = this.reader.verify({op:"saved",dir,record:r}).then(output => {
        r.output = output;
        finish(dir,r,"succeeded");
      }, () => finish(dir,r,"interrupted",{code:"HOST_RESTARTED",message:"重启后无法核验结果，保留冻结输入"}));
      this.track(work);
      return;
      }
    }
    finish(dir, r, "interrupted", {
      code: "HOST_RESTARTED",
      message: "宿主已重启，保留冻结输入",
    });
  }
  track(promise) {
    this.pending.add(promise);
    const remove = () => this.pending.delete(promise);
    promise.then(remove,remove);
  }
  async checkContinuation(entry, args, cancel) {
    const {model_id, expected_revision, expected_generation, parent_run_id, parent_index, parent_mode} = args;
    if (Object.keys(args).some(k=>!["action","model_id","expected_revision","expected_generation",
      "parent_run_id","parent_index","parent_mode"].includes(k)) ||
      !Number.isSafeInteger(expected_revision) || !model_id || !uuid.test(parent_run_id) ||
      (parent_mode!==undefined && !["continue","seed"].includes(parent_mode)))
      throw new Fault("INVALID_PARENT",422,"请提供当前项目、修订、有效的父运行和续算方式");
    if (!Number.isSafeInteger(expected_generation) || this.projects.catalog(entry).generation!==expected_generation)
      throw new Fault("PROJECT_CHANGED",409,"请重新读取当前项目的 generation");
    const model=this.projects.current(entry,model_id,expected_revision);
    if (model.model_family==="bsm1_open_steady") throw new Fault("INVALID_PARENT",422,"此检查仅用于普通续算");
    const {job:{payload}}=buildJob(model,{id:randomUUID(),now:now(),owner:entry.sessionId,seconds:600});
    return this.query(entry,"check-link",{run_id:parent_run_id,parent_index,parent_mode,payload},cancel);
  }
  async prepare(entry, args, cancel) {
    return this.buildReview(entry,args,cancel);
  }
  async buildReview(entry,args,cancel,batch) {
    const scope = this.projects.scope(entry);
    const signal = AbortSignal.any([scope.signal,this.shutdown.signal,cancel].filter(Boolean));
    signal.throwIfAborted();
    let {model_id, expected_revision, time_limit_sec, engine, steady_run_id, dry_run_id, weather, parent_run_id, parent_index, parent_mode, scenario_id} = args;
    const generation = this.projects.catalog(entry).generation;
    if (args.expected_generation !== undefined && args.expected_generation !== generation)
      throw new Fault("PROJECT_CHANGED",409);
    const current = batch?.model ?? this.projects.current(entry, model_id, expected_revision);
    requireOpenLoop(current);
    const frozen = scenario_id === undefined ? null : this.scenarios.load(entry,scenario_id);
    if (frozen && ([steady_run_id,dry_run_id,weather,parent_run_id,parent_index,parent_mode].some(v=>v!==undefined) ||
      (engine !== undefined && engine !== frozen.info.engine) ||
      (time_limit_sec !== undefined && time_limit_sec !== frozen.info.time_limit_sec)))
      throw new Fault("INVALID_INPUT",422,"命名工况使用已冻结的引擎、超时和起点");
    const model = frozen?.model ?? current;
    if (time_limit_sec === undefined) time_limit_sec = frozen?.info.time_limit_sec ?? 600;
    if (engine === undefined) engine = frozen?.info.engine;
    const id = randomUUID(),
      created = now();
    const {job,defaults} = frozen ? {job:frozen.job,defaults:frozen.info.defaults ?? []} :
      buildJob(model,{id,now:created,owner:entry.sessionId,seconds:time_limit_sec});
    const benchmark = model.model_family === "bsm1_open_steady";
    if (frozen) {
      Object.assign(job,{job_id:"job_"+id,request_id:id,idempotency_key:id,created_at:created});
      job.context = {...job.context,requested_by:entry.sessionId,trace_id:id};
      job.payload.simulation_input_id = "si_"+id;
      validators.validateContract("simulation_input",job.payload);
      validators.validateContract("compute_job",job);
    }
    let seed = frozen?.job.payload.metadata?.seed, parent = frozen?.job.metadata?.continuation ?
      {seed:frozen.job.metadata.continuation, summary:frozen.job.metadata.continuation_summary} : null;
    let assessment = frozen?.info.weather_evaluation;
    if (frozen && seed) weather = frozen.job.payload.metadata.benchmark.replace("bsm1_open_","");
    if (parent_mode !== undefined && (parent_run_id === undefined || !["continue", "seed"].includes(parent_mode)))
      throw new Fault("INVALID_PARENT", 422, "parent_mode 取 continue 或 seed，并与 parent_run_id 同用");
    if (parent_run_id !== undefined || parent_index !== undefined) {
      if (typeof parent_run_id !== "string" || !uuid.test(parent_run_id) || benchmark || [steady_run_id,dry_run_id,weather].some(v => v !== undefined))
        throw new Fault("INVALID_PARENT", 422, "请选择当前项目的普通父运行和保存点");
      const continuation = await this.query(entry,"continuation",{run_id:parent_run_id,index:parent_index,mode:parent_mode,payload:job.payload},signal);
      ({parent,assessment} = continuation);
      job.payload = continuation.payload;
      validators.validateContract("simulation_input", job.payload);
    }
    if (!frozen && (steady_run_id !== undefined || dry_run_id !== undefined || weather !== undefined)) {
      if (weather === undefined && steady_run_id !== undefined) weather = "dry";
      const wet = weather === "rain" || weather === "storm";
      const sourceId = wet ? dry_run_id : steady_run_id;
      if (!benchmark || (!wet && weather !== "dry") || (wet ? steady_run_id : dry_run_id) !== undefined ||
          typeof sourceId !== "string" || !uuid.test(sourceId))
        throw new Fault("INVALID_BSM1_SEED", 422, "旱天需要稳态运行 ID，雨天和暴雨需要天气名称与旱天运行 ID");
      const prepared = await this.query(entry,"weather",{run_id:sourceId,weather,payload:job.payload},signal);
      job.payload = prepared.payload;
      seed = prepared.seed;
      validators.validateContract("simulation_input", job.payload);
    }
    const transfers = job.payload.formula_transfers ?? [];
    const parameters = job.payload.parameters;
    const savedValues = checkOutputBudget(parameters, job.payload.nodes,
      job.payload.component_schema.components, job.payload.edges, transfers);
    const extended = !!parent || needsTransportChecks(job.payload) || model.model_family === "asm1" ||
      !!job.payload.component_schema.quantity_kinds?.length || job.payload.nodes.some(n => n.udm_model_snapshot?.meta?.schema_version === "udm_draft.v2");
    engine ??= "numpy";
    if (engine !== "numpy") throw new Fault("UNSUPPORTED_ENGINE", 422, "Lite 使用 NumPy/SciPy CPU 引擎");
    const computeHash = computeDigest(model);
    const {simulation_input_id:_inputId, ...physical} = job.payload;
    const activeHash = computeDigest(current);
    const key = digest(jsonBytes([scope.id,generation,model_id,computeRevision(current),activeHash,scenario_id ?? null,computeRevision(model),computeHash,physical,engine,time_limit_sec,parent?.seed,parent?.summary]));
    const check = async superseded => {
      const checkSignal = AbortSignal.any([signal,superseded]);
      checkSignal.throwIfAborted();
      const reactors = [];
      const validation = batch?.validation ?? {passed:new Set(), hits:0};
      const invalidReactors = [];
      for (const n of job.payload.nodes.filter((n) => !benchmark && n.node_type === "udm")) {
        const candidate = appliedCandidate(model, n.node_id);
        const issues = await validateKinetics(this.projects, model, candidate, n.node_id, engine, validation, checkSignal);
        if (this.shutdown.signal.aborted) throw new Fault("HOST_STOPPING",503);
        if (issues.length) invalidReactors.push({node_id:n.node_id,issues});
        reactors.push({ node_id: n.node_id, udm: candidate, binding: model.udm_workspace.bindings[n.node_id] });
      }
      if (invalidReactors.length) {
        const first = invalidReactors[0];
        throw new Fault("INVALID_UDM",422,first.node_id+" · "+first.issues[0].field+" · "+first.issues[0].message,
          {reactors:invalidReactors});
      }
      let version, inputFile;
      try {
        if (extended) {
          inputFile = path.join(this.projects.root, ".aw-preflight-" + id + ".json");
          writeJson(inputFile, job.payload);
        }
        version = await numpyCheck(this.ctx, this.projects, AbortSignal.any([checkSignal, AbortSignal.timeout(30000)]), inputFile);
      } catch (e) {
        if (e instanceof Fault) throw e;
        throw new Fault("ENV_NOT_READY", 503, engine + " · " + e.message);
      } finally {
        if (inputFile) fs.rmSync(inputFile, {force:true});
      }
      job.metadata = {
        ...(parent && {continuation:parent.seed}),
        // How the child took the parent's state (mode, zeroed round-off, nodes and components it kept), kept with the job.
        ...(parent?.summary && {continuation_summary:parent.summary}),
        engine, engine_version: version, plugin_version: BUILD,
        ...solverMetadata(model.model_family,job.payload),
      };
      checkSignal.throwIfAborted();
      this.projects.assertScope(entry,scope);
      const activeModel = this.projects.read(entry);
      if (activeModel.project_id !== model_id || this.projects.catalog(entry).generation !== generation)
        throw new Fault("PROJECT_CHANGED",409);
      if (!batch && (computeRevision(activeModel) !== computeRevision(current) || computeDigest(activeModel) !== activeHash))
        throw new Fault("REVISION_CONFLICT",409,"计算输入已改变，请重新预检");
      const model_sha256 = frozenDigest(model),
        job_sha256 = frozenDigest(job);
      const evaluation = parent ? null : steadyEvaluation(job.payload);
      const review = {
        generation,
        authorization_revision:this.projects.authorizationRevision(entry),
        active_compute_revision:computeRevision(current),
        run_id: id,
        model_id,
        source_revision: model.revision,
        ...(frozen && {scenario:{id:scenario_id,name:frozen.info.name,source_run_id:frozen.info.run_id}}),
        // A later revision that only moves nodes or marks zones keeps this review valid.
        compute_revision: computeRevision(model),
        compute_sha256: computeHash,
        time_limit_sec,
        job_sha256,
        model_sha256,
        defaults,
        model_name: model.editor.name,
        parameters: job.payload.parameters,
        components: job.payload.component_schema.components,
        input_summary: {
          ...(evaluation && {evaluation}),
          ...continuationRecord(job),
          ...(assessment && {weather_evaluation:assessment}),
          saved_values:savedValues,
          ...(job.payload.hydraulics ? {inlet_series:job.payload.hydraulics.inlets.filter(n=>n.forcing).map(n=>({id:n.node_id,name:n.forcing.source.name,sha256:n.forcing.source.sha256,...(n.forcing.source.slice && {slice:n.forcing.source.slice}),points:n.forcing.times_h.length,end_h:n.forcing.times_h.at(-1)}))} : {}),
          reactors,
          ...(job.payload.component_schema.quantity_kinds && {quantity_kinds:job.payload.component_schema.quantity_kinds}),
          ...(job.payload.component_schema.quantity_classes && {quantity_classes:job.payload.component_schema.quantity_classes}),
          ...(job.payload.component_schema.units && {units:job.payload.component_schema.units}),
          ...(benchmark ? { bsm1: {
            standard_inputs: job.payload.metadata.standard_inputs,
            ...(seed ? { seed, weather, forcing: job.payload.metadata.forcing_source.split("/").at(-1), first_flow_m3_h: job.payload.metadata.forcing[0].at(-1) / 24 } : {}),
            aeration: job.payload.nodes.filter(n => n.node_type === "udm").map(n => ({
              id: n.node_id, volume: n.initial_volume, kla_h: n.udm_parameter_values.kla_h,
            })),
          }, units: Object.fromEntries(job.payload.component_schema.components.map(k => [k, bsm1ConcentrationUnit(k)])) } : {}),
          transfers: transfers.map(g => ({group:g.group_id, edges:g.edges.length, flux_g_h:g.flux_g_h})),
          ...(reactors.length === 1 ? reactors[0] : {}),
          inlets: job.payload.nodes
            .filter((n) => n.is_inlet)
            .map((n) => ({
              id: n.node_id,
              concentrations: n.initial_concentrations,
            })),
          flows: job.payload.edges.map((e) => ({
            id: e.edge_id,
            flow_rate: e.flow_rate,
          })),
        },
        nodes: job.payload.nodes.length,
        edges: job.payload.edges.length + transfers.reduce((n,g) => n + g.edges.length,0),
        engine,
        worker_version: version,
        expires_at: Date.now() + 600000,
      };
      const referenceInput = frozen?.referenceInput ?? (assessment?.standard_history ?
        {weather:assessment.weather,roles:assessment.roles,parent} : null);
      return {review,job,model,scope,activeHash,activeRevision:computeRevision(current),args:{model_id,time_limit_sec,engine,scenario_id,
        ...(frozen ? {} : {steady_run_id,dry_run_id,weather,parent_run_id,parent_index,parent_mode})},
        ...(referenceInput && {referenceInput})};
    };
    return batch ? check(signal) : this.shareReview(entry.sessionId,key,check);
  }
  replaceIntent(owner) {
    const old = this.intents.get(owner);
    if (old) {
      this.replaced.set(old.review.run_id,{owner,model_id:old.review.model_id,hash:old.review.job_sha256,args:old.args,
        expired:Date.now()>=old.review.expires_at});
      if (this.replaced.size > 256) this.replaced.delete(this.replaced.keys().next().value);
    }
    this.intents.delete(owner);
  }
  cancelIssuing(owner) {
    const pending=this.issuing.get(owner);
    if (pending?.replace) pending.replace();
    else pending?.controller.abort(new Fault("INTENT_REPLACED",409,"新预检已取代本次请求"));
  }
  shareReview(owner,key,check) {
    const pending = this.issuing.get(owner);
    if (pending?.key === key) return pending.promise;
    this.cancelIssuing(owner);
    const current = this.intents.get(owner);
    if (current?.key === key && Date.now() < current.review.expires_at) {
      this.issuing.delete(owner);
      return current.review;
    }
    const ticket = {key,controller:new AbortController()};
    this.issuing.set(owner,ticket);
    ticket.promise = check(ticket.controller.signal).then(next => {
      if (this.issuing.get(owner) !== ticket)
        throw new Fault("INTENT_REPLACED",409,"后一次预检已取代本次请求，请重新核对所选工况");
      this.batches.replace(owner);
      this.replaceIntent(owner);
      this.intents.set(owner,{key,...next});
      return next.review;
    }).finally(() => {
      if (this.issuing.get(owner) === ticket) this.issuing.delete(owner);
    });
    this.track(ticket.promise);
    return ticket.promise;
  }
  record(entry, id) {
    return ownedRun(this.folder(entry,this.projects.catalog(entry).active),entry,id);
  }
  // Synchronous access for local script callers. All host and Agent queries use the reader.
  result(entry, id) {
    return readVerified(this.record(entry,id));
  }
  async query(entry, op, args, cancel) {
    const scope = this.projects.scope(entry);
    const signal = AbortSignal.any([scope.signal,this.shutdown.signal,cancel].filter(Boolean));
    const {active,generation} = this.projects.catalog(entry);
    const base = this.folder(entry,active);
    const model = ["continuation","check-link","parent","weather","run-sankey"].includes(op) || args.mode === "sankey"
      ? this.projects.read(entry,active) : undefined;
    const runtime = this.projects.runtime?.();
    const value = await this.reader.read({op, args, entry, base, model,
      runtime:{python:runtime?.python ?? process.env.AW_PYTHON}},signal);
    signal.throwIfAborted();
    this.projects.assertScope(entry,scope);
    const latest = this.projects.catalog(entry);
    if (latest.active !== active || latest.generation !== generation ||
        (model && this.projects.read(entry,active).revision !== model.revision))
      throw new Fault("PROJECT_CHANGED",409);
    return value;
  }
  async status(entry, id, cancel) {
    const scope = this.projects.scope(entry);
    const { r, dir } = this.record(entry, id);
    const signal = AbortSignal.any([scope.signal,this.shutdown.signal,cancel].filter(Boolean));
    const failed = r.status === "failed" && r.error?.code === "WORKER_FAILED" &&
      r.result_sha256 && (r.grid_accuracy || r.error?.context);
    try {
      if (failed) Object.assign(r, await this.reader.read({op:"failed",dir,record:r},signal));
      if (r.status === "succeeded") r.output = await this.reader.read({op:"saved",dir,record:r},signal);
    } catch (error) {
      if (error.code !== "ARTIFACT_INVALID") throw error;
      // Invalid data must not destroy the original record or become a continuation.
      delete r.output;
      delete r.grid_accuracy;
      r.status = "failed";
      r.error = {code:"ARTIFACT_INVALID", message:error.message};
    }
    signal.throwIfAborted();
    this.projects.assertScope(entry,scope);
    return r;
  }
  history(entry) {
    return this.historyPage(entry).runs;
  }
  historyPage(entry,before,succeeded=false) {
    if (before!==undefined && (typeof before!=="string" || !uuid.test(before)) || typeof succeeded!=="boolean")
      throw new Fault("INVALID_INPUT",422,"请用上一页末尾的运行编号翻页");
    const base = this.folder(entry, this.projects.catalog(entry).active);
    if (!fs.existsSync(base)) return {runs:[],total:0};
    const rows = [];
    for (const id of fs.readdirSync(checked(base)).filter((v) => uuid.test(v))) {
      try {
        const {r}=ownedRun(base,entry,id);
        if (!succeeded || r.status==="succeeded") rows.push(r);
      } catch (_unreadable) {
        // Keep intact runs listed; run-status reports the damaged record by ID.
      }
    }
    rows.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)) || b.run_id.localeCompare(a.run_id));
    const offset=before?rows.findIndex(r=>r.run_id===before)+1:0;
    if (before && !offset) throw new Fault("STALE_REFERENCE",409,"历史记录已变化，请刷新");
    return {runs:rows.slice(offset,offset+20),total:rows.length};
  }
  intent(entry, id, hash) {
    const p = this.intents.get(entry.sessionId);
    if (!p || p.review.run_id !== id || p.review.job_sha256 !== hash) {
      const old = this.replaced.get(id);
      if (old?.owner === entry.sessionId && old.hash === hash && old.model_id === this.projects.catalog(entry).active)
        throw old.expired ? this.intentFault("INTENT_EXPIRED","此确认单已超过 10 分钟有效期",id) :
          this.intentFault("INTENT_REPLACED","此确认单已被另一工况的预检替换",id);
      throw new Fault("INVALID_INTENT",409,"未找到匹配的确认单，请重新预检");
    }
    this.projects.assertScope(entry,p.scope);
    if (Date.now() >= p.review.expires_at) throw this.intentFault("INTENT_EXPIRED","此确认单已超过 10 分钟有效期",id);
    if (this.projects.catalog(entry).generation !== p.review.generation)
      throw new Fault("PROJECT_CHANGED", 409);
    if (this.projects.catalog(entry).active !== p.review.model_id)
      throw new Fault("PROJECT_CHANGED", 409);
    const active = this.projects.read(entry, p.review.model_id);
    if (computeRevision(active) !== p.activeRevision || computeDigest(active) !== p.activeHash)
      throw this.intentFault("REVISION_CONFLICT","计算输入已改为修订 " + computeRevision(active),id);
    const model = p.review.scenario ? p.model : active;
    if (computeRevision(model) !== p.review.compute_revision || computeDigest(model) !== p.review.compute_sha256)
      throw this.intentFault("REVISION_CONFLICT","工况已改变",id);
    return { p, model };
  }
  intentFault(code,reason,id) {
    return new Fault(code,409,reason + "，请重新预检",{action:"reprepare",run_id:id});
  }
  reprepare(entry,id,hash,signal) {
    const current = this.intents.get(entry.sessionId), old = this.replaced.get(id);
    const args = current?.review.run_id === id && current.review.job_sha256 === hash ? current.args :
      old?.owner === entry.sessionId && old.hash === hash ? old.args : null;
    const model = this.projects.read(entry);
    if (!args || args.model_id !== model.project_id) throw new Fault("INVALID_INTENT",409,"请在当前项目重新预检");
    return this.prepare(entry,{...args,expected_revision:model.revision},signal);
  }
  saveScenario(entry,{run_id,job_sha256,name}) {
    const pending = this.intents.get(entry.sessionId);
    if (pending?.review.run_id === run_id) {
      const {p} = this.intent(entry,run_id,job_sha256);
      return this.scenarios.save(entry,name,{...p.review,weather_evaluation:p.review.input_summary.weather_evaluation},p);
    }
    const {r,dir} = this.record(entry,run_id);
    if (r.job_sha256 !== job_sha256) throw new Fault("INVALID_INTENT",409,"冻结运行摘要不匹配");
    return this.scenarios.save(entry,name,r,readFrozen(dir,r));
  }
  existing(entry, id, hash) {
    try {
      const r = this.record(entry, id).r;
      if (r.job_sha256 !== hash) throw new Fault("INVALID_INTENT", 409);
      return r;
    } catch (e) {
      if (e.code !== "RUN_NOT_FOUND") throw e;
    }
  }
  async start(entry, id, hash, toolCall, signal) {
    signal?.throwIfAborted();
    const repeat = this.existing(entry, id, hash);
    if (repeat) return this.status(entry, id);
    if (this.shutdown.signal.aborted) throw new Fault("HOST_STOPPING", 503);
    const ticket = this.intent(entry, id, hash);
    const seed = ticket.p.job.metadata.continuation;
    if (seed && !ticket.p.review.scenario) {
      await this.query(entry,"parent",seed,signal);
      if (this.existing(entry,id,hash)) return this.status(entry,id);
      signal?.throwIfAborted();
    }
    const {p,model} = seed ? this.intent(entry,id,hash) : ticket;
    if (this.active)
      throw new Fault("BUSY", 409, "已有计算占用运行槽，请稍后重试");
    ensureFree(this);
    const {dir,r} = this.publishRun(entry,p,model);
    this.intents.delete(entry.sessionId);
    let jobId;
    try {
      jobId = this.ctx.jobs.start({
        kind: "aw-sim",
        owner: entry.sessionId,
        label: model.editor.name + " · r" + model.revision,
        ...(toolCall ? { toolCall } : {}),
        run: (handle) => this.execute(dir, r, handle),
      });
    } catch (e) {
      finish(dir, r, "failed", {
        code: "JOB_CONTROL_UNAVAILABLE",
        message: e.message,
      });
      return r;
    }
    // The workbench reads the saved result itself. Register its waiter immediately
    // so DSH does not wake an idle chat for this completion. Tool calls keep the
    // normal DSH notification path. Neither path blocks the start response.
    if (!toolCall) void this.collectWorkbenchJob(jobId, r.owner, r.time_limit_sec);
    return r;
  }
  publishRun(entry,p,model,extra={}) {
    const {run_id:id,job_sha256:hash} = p.review;
    // Display-only edits can change the serialized snapshot after preflight.
    const model_sha256 = frozenDigest(model);
    const base = this.folder(entry, model.project_id);
    fs.mkdirSync(base, { mode: 0o700, recursive: true });
    checked(base);
    const dir = path.join(base, id),
      stage = fs.mkdtempSync(path.join(base, ".preparing-"));
    const r = {
      ...extra,
      run_id: id,
      job_id: p.job.job_id,
      defaults:p.review.defaults,
      ...(p.review.scenario && {scenario:p.review.scenario}),
      ...continuationRecord(p.job),
      ...(p.review.input_summary.weather_evaluation && {weather_evaluation:p.review.input_summary.weather_evaluation}),
      ...(p.referenceInput && {reference_input_sha256:digest(jsonBytes(p.referenceInput))}),
      ...(p.job.metadata?.transport_audit && {transport_audit: 1}),
      ...(p.review.input_summary.evaluation && {evaluation:p.review.input_summary.evaluation}),
      ...(p.job.payload.metadata?.benchmark ? { benchmark: p.job.payload.metadata.benchmark } : {}),
      dsh_job_id: null,
      owner: entry.sessionId,
      model_id: model.project_id,
      source_revision: model.revision,
      compute_revision: computeRevision(model),
      // The snapshot below is the project as it is now, layout included.
      model_sha256,
      job_sha256: hash,
      time_limit_sec: p.review.time_limit_sec,
      engine: p.review.engine,
      plugin_version: BUILD,
      worker_version: p.review.worker_version,
      status: "preparing",
      created_at: now(),
    };
    try {
      if (p.referenceInput) writeJson(path.join(stage, "reference-input.json"), p.referenceInput);
      writeJson(path.join(stage, "model.snapshot.json"), model);
      writeJson(path.join(stage, "job.json"), p.job);
      fs.mkdirSync(path.join(stage, "artifacts"), { mode: 0o700 });
      saveRecord(stage, r);
      fs.renameSync(stage, dir);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    return {dir,r};
  }
  async collectWorkbenchJob(id, owner, seconds) {
    try {
      // A bounded wait can expire while the worker is stopping.
      let job;
      do {
        job = await this.ctx.jobs.wait(id, seconds * 1000, owner);
      } while (job.status === "running" || job.status === "stopping");
    } catch (error) {
      if (!this.shutdown.signal.aborted) logUnexpected(this.ctx, "workbench job wait", error);
    }
  }
  execute(dir, r, handle, slot) {
    r.dsh_job_id = handle.id;
    r.status = "running";
    saveRecord(dir, r);
    const abort = new AbortController();
    const stop = (status = "cancelled") => {
      if (abort.signal.aborted || !live.has(r.status)) return;
      r.status = "stopping";
      r.stop_reason = status;
      try {
        saveRecord(dir, r);
      } finally {
        abort.abort();
      }
    };
    const active = { stop };
    if (slot) slot.child=active;
    else this.active = active;
    const timer = setTimeout(() => stop("timed_out"), r.time_limit_sec * 1000);
    const work = async () => {
      let proc,
        terminal = "failed",
        error;
      try {
        handle.append("已冻结输入 · r" + r.source_revision + "\n");
        const runtime = this.projects.runtime?.();
        proc = launchWorker(
          this.ctx,
          this.projects,
          [
            "--numpy",
            "--run-job",
            path.join(dir, "job.json"),
            "--artifact-dir",
            path.join(dir, "artifacts"),
            "--adapter-validation-mode",
            "strict",
          ],
          abort.signal,
          runtime,
        );
        const outcome = await workerExit(proc,abort.signal);
        if (!abort.signal.aborted) {
          const out = proc.collected.stdout.readFrom(0);
          if (outcome.signal || outcome.exitCode !== 0 && (!out.text.trim() || outcome.exitCode !== 1))
            throw new Fault("WORKER_PROCESS_EXIT",422,"计算进程异常退出",{exit_code:outcome.exitCode});
          if (out.lossy) throw new Fault("WORKER_REPORT_INVALID",422,"计算回执超限");
          const verified = await this.reader.verify({op:"verify",dir,record:r,text:out.text},abort.signal);
          const {parsed} = verified;
          let {output} = verified;
          const verify = async () => (await this.reader.verify({op:"verify",dir,record:r,parsed},abort.signal)).output;
          if (output && outcome.exitCode !== 0) throw new Fault("WORKER_PROCESS_EXIT",422,"进程退出码与回执不符");
          if (output && r.engine === "numpy" && r.transport_audit === 1) {
            const replay = launchWorker(this.ctx, this.projects, ["--numpy", "--audit-job", path.join(dir, "job.json"),
              "--artifact-dir", path.join(dir, "artifacts")], abort.signal);
            const finished = await workerExit(replay,abort.signal);
            const text = replay.collected.stdout.readFrom(0);
            if (finished.exitCode !== 0) throw new Fault("AUDIT_FAILED",422,"独立水量和传质重放未完成");
            parsed.data.transport_audit = reportJSON(text);
            if (parsed.data.transport_audit?.passed !== true) throw new Fault("AUDIT_FAILED",422,"独立水量和传质重放未通过");
            output = await verify();
          }
          if (output && r.weather_evaluation?.standard_history) {
            try {
              const ref = launchWorker(this.ctx, this.projects, ["--numpy", "--weather-reference", path.join(dir, "job.json")], abort.signal);
              const done = await workerExit(ref,abort.signal);
              const content = ref.collected.stdout.readFrom(0);
              if (done.exitCode !== 0 || content.lossy) throw Error("逐组分参考积分未完成");
              const response = reportJSON(content);
              if (response.input_sha256 !== r.reference_input_sha256) throw Error("逐组分参考输入摘要错误");
              parsed.data.weather_reference = response;
              output = await verify();
            } catch (err) {
              abort.signal.throwIfAborted();
              parsed.data.weather_reference_error = "REFERENCE_FAILED · " + err.message;
              delete parsed.data.weather_reference;
              output = await verify();
            }
          }
          abort.signal.throwIfAborted();
          if (parsed.status === "failed" && parsed.summary.grid_accuracy?.attempts)
            r.grid_accuracy = parsed.summary.grid_accuracy;
          writeJson(path.join(dir, "result.json"), parsed);
          r.result_sha256 = digest(jsonBytes(parsed));
          r.exit_code = outcome.exitCode;
          if (outcome.exitCode !== 0 || parsed.status !== "succeeded")
            throw new Fault("WORKER_FAILED", 422,
              parsed.summary?.error_message ??
                "worker " + parsed.status + " / exit " + outcome.exitCode, parsed.summary?.numerical_issue,
            );
          r.output = output;
          saveRecord(dir, r);
          terminal = "succeeded";
        }
      } catch (e) {
        error = asError(e);
      } finally {
        try {
          if (proc) {
            const log = proc.collected.stderr.readFrom(0);
            fs.writeFileSync(
              path.join(dir, "stderr.log"),
              (log.lossy ? "[前段已截断]\n" : "") + log.text,
              { mode: 0o600 },
            );
          }
          if (abort.signal.aborted) {
            terminal = r.stop_reason;
            error = undefined;
          }
          finish(dir, r, terminal, error);
        } finally {
          clearTimeout(timer);
          if (slot) slot.child=null;
          else this.active = null;
        }
      }
      return {
        status:
          terminal === "succeeded"
            ? "completed"
            : terminal === "cancelled"
              ? "killed"
              : "failed",
        detail: terminal + (error ? " · " + error.code : ""),
      };
    };
    active.done = work();
    return { cancel: () => stop(), done: active.done };
  }
  stop(entry, id) {
    const { r } = this.record(entry, id);
    if (r.sim_batch_id && live.has(r.status)) throw new Fault("BATCH_ACTIVE",409,"请按批次编号停止整批");
    if (live.has(r.status))
      this.ctx.jobs.kill(r.dsh_job_id, entry.sessionId, "用户停止");
    return this.status(entry, id);
  }
  async close() {
    this.shutdown.abort();
    this.batches.close();
    const checks = [...this.pending];
    this.intents.clear(); this.replaced.clear(); this.issuing.clear();
    const a = this.active;
    try {
      if (a) {
        a.stop();
        await a.done;
      }
    } finally {
      await Promise.allSettled(checks);
      await this.reader.close();
    }
  }
}
