import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { computeDigest, digest, Fault, writeJson } from "./projects.js";
import { computeRevision } from "../shared/document.js";
import { appliedCandidate, validateKinetics } from "./udm.js";
import { buildJob } from "./build-job.js";
import { checkOutputBudget } from "./compile-job.js";
import { steadyEvaluation } from "./bsm1-steady-evaluation.js";
import { applyContinuation, continuationPoint } from "./continuation.js";
import { weatherAssessment } from "./weather-assessment.js";
import { prepareWeather } from "./bsm1-weather.js";
import validators from "../lib/contracts.cjs";
import { bsm1ConcentrationUnit } from "./bsm1.js";
import { launchWorker, numpyCheck } from "./worker.js";
import {
  checked,
  uuid,
  readJSON,
  frozenDigest,
  jsonBytes,
  saveRecord,
  verifyResult,
  verifyFailure,
  verifySaved,
  VerifiedResults,
} from "./run-files.js";
import { BUILD } from "../shared/version.js";
import { Scenarios, readFrozen } from "./scenarios.js";

const live = new Set(["preparing", "running", "stopping"]);
const now = () => new Date().toISOString();
const missing = () => new Fault("RUN_NOT_FOUND", 404);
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
    this.resultCache = new VerifiedResults();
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
      if (!fs.existsSync(base)) continue;
      for (const id of fs
        .readdirSync(checked(base))
        .filter((v) => uuid.test(v))) {
        try {
          this.recoverRun(path.join(base, id));
        } catch (_damagedRecord) {
          // A damaged run stays on disk for inspection and reports ARTIFACT_INVALID on access.
        }
      }
    }
  }
  recoverRun(folder) {
    const dir = checked(folder),
      r = runRecord(dir);
    if (!live.has(r.status)) return;
    if (r.status !== "stopping" && r.exit_code === 0 && r.result_sha256) {
      try {
        r.output = verifySaved(dir, r);
        finish(dir, r, "succeeded");
        return;
      } catch (_verificationError) {
        // Unverifiable saved output is marked interrupted below.
      }
    }
    finish(dir, r, "interrupted", {
      code: "HOST_RESTARTED",
      message: "宿主已重启，保留冻结输入",
    });
  }
  async prepare(entry, args) {
    let {model_id, expected_revision, time_limit_sec, engine, steady_run_id, dry_run_id, weather, parent_run_id, parent_index, scenario_id} = args;
    const generation = this.projects.catalog(entry).generation;
    const current = this.projects.current(entry, model_id, expected_revision);
    const frozen = scenario_id === undefined ? null : this.scenarios.load(entry,scenario_id);
    if (frozen && ([steady_run_id,dry_run_id,weather,parent_run_id,parent_index].some(v=>v!==undefined) ||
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
    let seed = frozen?.job.payload.metadata?.seed, parent = frozen?.job.metadata?.continuation ? {seed:frozen.job.metadata.continuation} : null;
    let assessment = frozen?.info.weather_evaluation;
    if (frozen && seed) weather = frozen.job.payload.metadata.benchmark.replace("bsm1_open_","");
    if (parent_run_id !== undefined || parent_index !== undefined) {
      if (typeof parent_run_id !== "string" || !uuid.test(parent_run_id) || benchmark || [steady_run_id,dry_run_id,weather].some(v => v !== undefined))
        throw new Fault("INVALID_PARENT", 422, "请选择当前项目的普通父运行和保存点");
      const source = this.result(entry, parent_run_id);
      parent = applyContinuation(job.payload, model, source, parent_index);
      assessment = weatherAssessment(job.payload, source, parent.seed);
      validators.validateContract("simulation_input", job.payload);
    }
    if (!frozen && (steady_run_id !== undefined || dry_run_id !== undefined || weather !== undefined)) {
      if (weather === undefined && steady_run_id !== undefined) weather = "dry";
      const wet = weather === "rain" || weather === "storm";
      const sourceId = wet ? dry_run_id : steady_run_id;
      if (!benchmark || (!wet && weather !== "dry") || (wet ? steady_run_id : dry_run_id) !== undefined ||
          typeof sourceId !== "string" || !uuid.test(sourceId))
        throw new Fault("INVALID_BSM1_SEED", 422, "旱天需要稳态运行 ID，雨天和暴雨需要天气名称与旱天运行 ID");
      seed = prepareWeather(job.payload, this.result(entry, sourceId), model_id, weather);
      validators.validateContract("simulation_input", job.payload);
    }
    const transfers = job.payload.formula_transfers ?? [];
    const parameters = job.payload.parameters;
    const savedValues = checkOutputBudget(parameters, job.payload.nodes,
      job.payload.component_schema.components, job.payload.edges, transfers);
    const variableVolume = job.payload.nodes.some(n => n.volume_mode === "variable");
    const explicitSolver = parameters.solver_method !== "scipy_solver" || parameters.max_step_h !== undefined;
    const extended = !!parent || variableVolume || explicitSolver || !!job.payload.hydraulics || transfers.length > 0 || model.model_family === "asm1" ||
      !!job.payload.component_schema.quantity_kinds?.length || job.payload.nodes.some(n => n.udm_model_snapshot?.meta?.schema_version === "udm_draft.v2");
    engine ??= "numpy";
    if (engine !== "numpy") throw new Fault("UNSUPPORTED_ENGINE", 422, "Lite 使用 NumPy/SciPy CPU 引擎");
    const computeHash = computeDigest(model);
    const {simulation_input_id:_inputId, ...physical} = job.payload;
    const key = digest(jsonBytes([generation,model_id,scenario_id ?? null,computeRevision(model),computeHash,physical,engine,time_limit_sec,parent?.seed]));
    return this.shareReview(entry.sessionId, key, async () => {
      const reactors = [];
      const validation = {passed:new Set(), hits:0};
      const invalidReactors = [];
      for (const n of job.payload.nodes.filter((n) => !benchmark && n.node_type === "udm")) {
        const candidate = appliedCandidate(model, n.node_id);
        const issues = await validateKinetics(this.projects, model, candidate, n.node_id, engine, validation);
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
        version = await numpyCheck(this.ctx, this.projects, AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(30000)]), inputFile);
      } catch (e) {
        if (e instanceof Fault) throw e;
        throw new Fault("ENV_NOT_READY", 503, engine + " · " + e.message);
      } finally {
        if (inputFile) fs.rmSync(inputFile, {force:true});
      }
      job.metadata = {
        ...(parent && {continuation:parent.seed}),
        engine, engine_version: version, plugin_version: BUILD, device: "cpu",
        dtype: "float64", solver: benchmark || parameters.solver_method === "bdf_sparse" ? "BDF" : "LSODA",
        ...(!benchmark && parameters.solver_method === "bdf_sparse" && { grid_accuracy: 1 }),
        rtol: parameters.tolerance, atol: parameters.tolerance,
        ...(engine === "numpy" && ["udm", "material_balance"].includes(model.model_family) &&
          (variableVolume || explicitSolver || transfers.length || job.payload.hydraulics)
          ? { transport_audit: 1, max_step_h: parameters.max_step_h ?? null } : {}),
      };
      const activeModel = this.projects.read(entry);
      if (activeModel.project_id !== model_id || this.projects.catalog(entry).generation !== generation)
        throw new Fault("PROJECT_CHANGED",409);
      if (!frozen && (computeRevision(activeModel) !== computeRevision(model) || computeDigest(activeModel) !== computeHash))
        throw new Fault("REVISION_CONFLICT",409,"计算输入已改变，请重新预检");
      const model_sha256 = frozenDigest(model),
        job_sha256 = frozenDigest(job);
      const evaluation = parent ? null : steadyEvaluation(job.payload);
      const review = {
        generation,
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
          ...(parent && {continuation:parent.seed}),
          ...(assessment && {weather_evaluation:assessment}),
          saved_values:savedValues,
          ...(job.payload.hydraulics ? {inlet_series:job.payload.hydraulics.inlets.filter(n=>n.forcing).map(n=>({id:n.node_id,name:n.forcing.source.name,sha256:n.forcing.source.sha256,points:n.forcing.times_h.length,end_h:n.forcing.times_h.at(-1)}))} : {}),
          reactors,
          ...(job.payload.component_schema.quantity_kinds && {quantity_kinds:job.payload.component_schema.quantity_kinds}),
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
      return {review,job,model,args:{model_id,time_limit_sec,engine,scenario_id,
        ...(frozen ? {} : {steady_run_id,dry_run_id,weather,parent_run_id,parent_index})},
        ...(referenceInput && {referenceInput})};
    });
  }
  shareReview(owner,key,check) {
    const pending = this.issuing.get(owner);
    if (pending?.key === key) return pending.promise;
    const current = this.intents.get(owner);
    if (current?.key === key && Date.now() < current.review.expires_at) {
      this.issuing.delete(owner);
      return current.review;
    }
    const ticket = {key};
    this.issuing.set(owner,ticket);
    ticket.promise = check().then(next => {
      if (this.issuing.get(owner) !== ticket)
        throw new Fault("INTENT_REPLACED",409,"后一次预检已取代本次请求，请重新核对所选工况");
      const old = this.intents.get(owner);
      if (old) {
        this.replaced.set(old.review.run_id,{owner,model_id:old.review.model_id,hash:old.review.job_sha256,args:old.args,
          expired:Date.now()>=old.review.expires_at});
        if (this.replaced.size > 256) this.replaced.delete(this.replaced.keys().next().value);
      }
      this.intents.set(owner,{key,...next});
      return next.review;
    }).finally(() => {
      if (this.issuing.get(owner) === ticket) this.issuing.delete(owner);
    });
    return ticket.promise;
  }
  record(entry, id) {
    if (!uuid.test(id)) throw missing();
    const dir = path.join(
      this.folder(entry, this.projects.catalog(entry).active),
      id,
    );
    if (!fs.existsSync(dir)) throw missing();
    const r = runRecord(checked(dir));
    if (r.owner !== entry.sessionId || r.run_id !== id) throw missing();
    return { dir, r };
  }
  result(entry, id, cacheQuery = false) {
    const { r, dir } = this.record(entry, id);
    if (r.status !== "succeeded")
      throw new Fault(
        r.error?.code === "ARTIFACT_INVALID"
          ? "ARTIFACT_INVALID"
          : "RESULT_UNAVAILABLE",
        422,
        r.run_id +
          " · " +
          r.status +
          " · " +
          (r.error?.message ?? "需要已成功的运行"),
      );
    try {
      return verifySaved(dir, r, true, cacheQuery ? this.resultCache : undefined);
    } catch (e) {
      throw new Fault("ARTIFACT_INVALID", 422, r.run_id + " · " + e.message);
    }
  }
  status(entry, id) {
    const { r, dir } = this.record(entry, id);
    if (r.status === "failed" && r.error?.code === "WORKER_FAILED" && r.result_sha256 && (r.grid_accuracy || r.error?.context)) {
      try {
        Object.assign(r, verifyFailure(dir, r));
      } catch (error) {
        delete r.grid_accuracy;
        r.error = {code:"ARTIFACT_INVALID", message:error.message};
      }
    }
    if (r.status === "succeeded") {
      try {
        r.output = verifySaved(dir, r);
      } catch (e) {
        delete r.output;
        finish(dir, r, "failed", {
          code: "ARTIFACT_INVALID",
          message: e.message,
        });
      }
    }
    return r;
  }
  history(entry) {
    const base = this.folder(entry, this.projects.catalog(entry).active);
    if (!fs.existsSync(base)) return [];
    const rows = [];
    for (const id of fs.readdirSync(checked(base)).filter((v) => uuid.test(v))) {
      try {
        rows.push(this.record(entry, id).r);
      } catch (_unreadable) {
        // Keep intact runs listed; run-status reports the damaged record by ID.
      }
    }
    return rows
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 20);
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
    if (Date.now() >= p.review.expires_at) throw this.intentFault("INTENT_EXPIRED","此确认单已超过 10 分钟有效期",id);
    if (this.projects.catalog(entry).generation !== p.review.generation)
      throw new Fault("PROJECT_CHANGED", 409);
    if (this.projects.catalog(entry).active !== p.review.model_id)
      throw new Fault("PROJECT_CHANGED", 409);
    const model = p.review.scenario ? p.model : this.projects.read(entry, p.review.model_id);
    if (computeRevision(model) !== p.review.compute_revision || computeDigest(model) !== p.review.compute_sha256)
      throw this.intentFault("REVISION_CONFLICT","计算输入已改为修订 " + computeRevision(model),id);
    const seed = p.job.metadata.continuation;
    if (seed && !p.review.scenario) {
      const source = this.result(entry, seed.run_id);
      if (JSON.stringify(continuationPoint(source, model.project_id, seed.index).seed) !== JSON.stringify(seed))
        throw new Fault("PARENT_CHANGED", 409, "父运行保存点或冻结摘要已改变，请重新预检");
    }
    return { p, model };
  }
  intentFault(code,reason,id) {
    return new Fault(code,409,reason + "，请重新预检",{action:"reprepare",run_id:id});
  }
  reprepare(entry,id,hash) {
    const current = this.intents.get(entry.sessionId), old = this.replaced.get(id);
    const args = current?.review.run_id === id && current.review.job_sha256 === hash ? current.args :
      old?.owner === entry.sessionId && old.hash === hash ? old.args : null;
    const model = this.projects.read(entry);
    if (!args || args.model_id !== model.project_id) throw new Fault("INVALID_INTENT",409,"请在当前项目重新预检");
    return this.prepare(entry,{...args,expected_revision:model.revision});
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
  start(entry, id, hash, toolCall) {
    const repeat = this.existing(entry, id, hash);
    if (repeat) return this.status(entry, id);
    if (this.shutdown.signal.aborted) throw new Fault("HOST_STOPPING", 503);
    const { p, model } = this.intent(entry, id, hash);
    if (this.active)
      throw new Fault("BUSY", 409, "已有计算占用运行槽，请稍后重试");
    // Display-only edits can change the serialized snapshot after preflight.
    const model_sha256 = frozenDigest(model);
    const base = this.folder(entry, model.project_id);
    fs.mkdirSync(base, { mode: 0o700, recursive: true });
    checked(base);
    const dir = path.join(base, id),
      stage = fs.mkdtempSync(path.join(base, ".preparing-"));
    const r = {
      run_id: id,
      job_id: p.job.job_id,
      defaults:p.review.defaults,
      ...(p.review.scenario && {scenario:p.review.scenario}),
      ...(p.job.metadata?.continuation && {continuation:p.job.metadata.continuation}),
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
    this.intents.delete(entry.sessionId);
    try {
      this.ctx.jobs.start({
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
    }
    return r;
  }
  execute(dir, r, handle) {
    r.dsh_job_id = handle.id;
    r.status = "running";
    saveRecord(dir, r);
    const abort = new AbortController();
    const stop = (status = "cancelled") => {
      if (abort.signal.aborted) return;
      r.status = "stopping";
      r.stop_reason = status;
      try {
        saveRecord(dir, r);
      } finally {
        abort.abort();
      }
    };
    const active = { stop };
    this.active = active;
    const timer = setTimeout(() => stop("timed_out"), r.time_limit_sec * 1000);
    const work = async () => {
      let proc,
        directExited = false,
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
        const outcome = await proc.done;
        directExited = true;
        if (!abort.signal.aborted) {
          const out = proc.collected.stdout.readFrom(0);
          if (out.lossy) throw Error("worker stdout 超限");
          let parsed, output;
          try {
            parsed = JSON.parse(out.text);
            output = verifyResult(dir, r, parsed);
          } catch (e) {
            throw new Fault("ARTIFACT_INVALID", 422, e.message);
          }
          if (output && r.engine === "numpy" && r.transport_audit === 1) {
            const replay = launchWorker(this.ctx, this.projects, ["--numpy", "--audit-job", path.join(dir, "job.json"),
              "--artifact-dir", path.join(dir, "artifacts")], abort.signal);
            const finished = await replay.done;
            const text = replay.collected.stdout.readFrom(0);
            if (finished.exitCode !== 0 || text.lossy) throw new Fault("ARTIFACT_INVALID", 422, "独立水量和传质重放未完成");
            parsed.data.transport_audit = JSON.parse(text.text);
            output = verifyResult(dir, r, parsed);
          }
          if (output && r.weather_evaluation?.standard_history) {
            try {
              const ref = launchWorker(this.ctx, this.projects, ["--numpy", "--weather-reference", path.join(dir, "job.json")], abort.signal);
              const done = await ref.done;
              const content = ref.collected.stdout.readFrom(0);
              if (done.exitCode !== 0 || content.lossy) throw Error("逐组分参考积分未完成");
              const response = JSON.parse(content.text);
              if (response.input_sha256 !== r.reference_input_sha256) throw Error("逐组分参考输入摘要错误");
              parsed.data.weather_reference = response;
              output = verifyResult(dir, r, parsed);
            } catch (err) {
              parsed.data.weather_reference_error = err.message;
              delete parsed.data.weather_reference;
            }
          }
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
            // NumPy, including its audit and reference modes, runs in one Python
            // process. Its exit closes the artifacts and releases the compute lock.
            if (!directExited) {
              try { await proc.waitForExit(); }
              catch (e) { terminal = "failed"; error ??= asError(e); }
            }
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
          this.active = null;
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
    if (live.has(r.status))
      this.ctx.jobs.kill(r.dsh_job_id, entry.sessionId, "用户停止");
    return this.status(entry, id);
  }
  async close() {
    this.shutdown.abort();
    const checks = [...this.issuing.values()].map(ticket=>ticket.promise);
    this.intents.clear(); this.replaced.clear(); this.issuing.clear();
    const a = this.active;
    if (a) {
      a.stop();
      await a.done;
    }
    await Promise.allSettled(checks);
  }
}
