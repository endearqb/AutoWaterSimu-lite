import { isDeepStrictEqual as equal } from "node:util";
import { randomUUID } from "node:crypto";
import validators from "../lib/contracts.cjs";
import { computeRevision, projectVersion, requireOpenLoop, validateGraph } from "../shared/document.js";
import { Fault } from "../shared/fault.js";
import { portableDraft, verifyImportedBindings } from "./udm.js";
import { compileTransfers } from "./transfers.js";
import { checkOutputBudget } from "./compile-job.js";
import { steadyEvaluation } from "./bsm1-steady-evaluation.js";
import { buildJob, solverMetadata } from "./build-job.js";
import { baseIdentity, checkMember, finishedBatches, seal, verifiedProgress, verifyManifest } from "./batch-files.js";
import { applyRow, contentHash, effectiveInputHash, expandTable } from "./batch-table.js";
import { continuationRecord } from "./run-files.js";
import { applyContinuation } from "./continuation.js";
import { prepareWeather } from "./bsm1-weather.js";
import { weatherAssessment } from "./weather-assessment.js";
import { jsonBytes, uuid, verifyFrozenResult } from "./run-files.js";
import { Members, draftName, ensure, hashBytes, parseMember, readProject,
  decodeBackup, encodeBackup, supportedBackupVersion } from "./backup-format.js";

const portableOwner = "aw-lite-portable";
const projectId = /^(?:A|B|[wp]_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
// Frozen jobs can predate the introduction of Lite backup manifests.
const legacyJobVersion = /^0\.(?:1\.[01]|2\.[0-3]|29\.[0-3])$/;
const commonRecord = ["run_id","model_id","source_revision","owner","time_limit_sec","engine","created_at",
  "model_sha256","job_sha256","defaults","weather_evaluation","reference_input_sha256"];
const scenarioKeys = [...commonRecord,"scenario_id","name"];
const runKeys = [...commonRecord,"job_id","compute_revision","plugin_version","worker_version","dsh_job_id",
  "scenario","continuation","transport_audit","evaluation","benchmark","result_sha256","output","exit_code",
  "sim_batch_id","case_id","effective_input_sha256","status","finished_at","stop_reason","error","grid_accuracy"];
const terminal = ["succeeded","failed","cancelled","timed_out","interrupted"];
const fields = (obj, keys, label) => {
  ensure(obj && typeof obj === "object" && !Array.isArray(obj), label+" · 应为对象");
  for (const key of Object.keys(obj)) ensure(keys.includes(key), label+" · 不支持字段 "+key);
};
const control = new Set(["control","controllers","sensors","actuators","closed_loop","control_state",
  "controlled_flow","controller_id","actuator_id","controller_state","control_config","control_system"]);
const privateKeys = new Set(["capability","capabilityHash","capability_hash","recovery_code","ticket","ticketHash",
  "apply_mode","applyMode","authorization","session_id","sessionId","access_token","credentials","__proto__","prototype","constructor"]);
function inspect(value, depth = 0) {
  if (typeof value === "number") ensure(Number.isFinite(value),"包含非有限值");
  if (!value || typeof value !== "object") return;
  ensure(depth < 80,"嵌套层数过多");
  if (Array.isArray(value)) {
    for (const child of value) inspect(child,depth+1);
  } else for (const [key,child] of Object.entries(value)) {
    if (control.has(key) || (key === "flow_rule" && child === "controlled") ||
        (key === "benchmark" && String(child).startsWith("bsm1_closed")))
      throw new Fault("UNSUPPORTED_CONTROL",422,"Lite 只支持开环项目 · "+key);
    ensure(!privateKeys.has(key),"不支持的私有字段 · "+key);
    inspect(child,depth+1);
  }
}

function validatedModel(model, id) {
  fields(model,["schema_version","project_id","revision","compute_revision","editor","model_family","udm_workspace"],"模型");
  ensure(model.schema_version === projectVersion(model.editor) && model.project_id === id &&
    Number.isSafeInteger(model.revision) && model.revision > 0 &&
    (model.compute_revision === undefined || (Number.isSafeInteger(model.compute_revision) &&
      model.compute_revision > 0 && model.compute_revision <= model.revision)), "项目 ID、格式或修订不符");
  requireOpenLoop(model);
  const graph = model.editor;
  validateGraph(graph);
  fields(graph,["schema_version","graph_id","exported_at","name","nodes","edges","viewport","metadata","ui_state"],"画布");
  const meta = graph.metadata ?? {};
  fields(meta,["timeSegments","calculationParameters","component_schema","customParameters","quantity_kinds",
    "template_source","authoring_mode","transfer_groups","transfer_display","asm1_variant","case_sha256","reference","legacy"],"画布配置");
  if (meta.component_schema !== undefined) {
    const c = meta.component_schema;
    fields(c,["component_schema_id","components","unit","quantity_classes"],"组分定义");
    ensure((c.component_schema_id === undefined || (typeof c.component_schema_id === "string" &&
      !/\.v(?!1$)\d+$/.test(c.component_schema_id))) && (c.components === undefined ||
      (Array.isArray(c.components) && c.components.every(v=>typeof v === "string" && v.trim()) &&
       new Set(c.components).size === c.components.length)), "组分版本、名称或列表无效");
  }
  if (meta.calculationParameters !== undefined)
    fields(meta.calculationParameters,["hours","steps_per_hour","solver_method","tolerance","max_step_h"],"计算设置");
  const family = model.model_family;
  ensure(["material_balance","udm","asm1","bsm1_open_steady"].includes(family), "不支持模型族 "+family);
  const types = ["input","output","tank"];
  if (family === "udm") types.push("udm");
  if (family === "asm1" || family === "bsm1_open_steady") types.push("asm1");
  ensure(graph.nodes.every(n=>types.includes(n.type)) && (family === "udm" || !model.udm_workspace) &&
    (family === "bsm1_open_steady") === (graph.metadata?.template_source === "bsm1_open_flow") &&
    (family !== "asm1" || graph.metadata?.asm1_variant === "autowatersimu_19"), "模型族与设备或模板不兼容");
  ensure(graph.name.trim() && !/\p{Cc}/u.test(graph.name),"项目名称无效");
  compileTransfers(graph);
  // Reuse the import checks and strip local review receipts, never a solver run.
  verifyImportedBindings(model);
  const ws = model.udm_workspace;
  if (ws) {
    fields(ws,["schema_version","bindings","versions"],"UDM 工作区");
    for (const v of ws.versions) fields(v,["model_id","version","hash","definition"],"UDM 版本");
    for (const [id,b] of Object.entries(ws.bindings))
      fields(b,["model_id","version","hash","variable_bindings","parameter_overrides"],"UDM 绑定 "+id);
  }
  return model;
}

function located(label, fn) {
  try { return fn(); }
  catch (err) {
    throw new Fault(err instanceof Fault ? err.code : "INVALID_BACKUP",err instanceof Fault ? err.status : 422,
      label+" · "+(err instanceof Fault ? err.message : "记录字段或格式无效"));
  }
}

function verifiedJob(row, parent) {
  const {record:r, model, job, reference} = row;
  const meta = job.metadata;
  fields(meta,["engine","engine_version","plugin_version","device","dtype","solver","rtol","atol",
    "grid_accuracy","transport_audit","max_step_h","continuation","continuation_summary"],"计算元数据");
  ensure(r.engine === "numpy" && meta.engine === "numpy" && meta.device === "cpu" && meta.dtype === "float64" &&
    typeof meta.engine_version === "string" && /^numpy\/\d+\.\d+\.\d+ scipy\/\d+\.\d+\.\d+ python\/3\.\d+\.\d+$/.test(meta.engine_version) &&
    (supportedBackupVersion(meta.plugin_version) || legacyJobVersion.test(meta.plugin_version)),
    "不兼容的计算引擎或插件版本");
  ensure(uuid.test(r.run_id) && Number.isFinite(Date.parse(job.created_at)) && r.source_revision === model.revision &&
    Number.isSafeInteger(r.time_limit_sec) && r.time_limit_sec > 0 && r.time_limit_sec <= 600,
    "任务身份、修订、时限或时间不符");
  validators.validateContract("compute_job", job);
  validators.validateContract("simulation_input", job.payload);
  requireOpenLoop(job.payload);
  // Recompile the snapshot without invoking Python. A valid digest alone is
  // insufficient if the job belongs to a different graph or reaction definition.
  const {job:expected,defaults} = buildJob(model,{id:r.run_id,owner:r.owner,now:job.created_at,seconds:r.time_limit_sec});
  const seed = job.payload.metadata?.seed;
  ensure(!(seed && meta.continuation),"不能同时指定两种父运行");
  if (meta.continuation) {
    const point = applyContinuation(expected.payload,model,parent,meta.continuation.index,{mode:meta.continuation_summary?.mode});
    point.summary.is_last = point.seed.index === parent.series.timestamps.length-1;
    if (meta.continuation_summary) ensure(equal(point.summary,meta.continuation_summary),"继承方式或保留的起始状态不符");
    ensure(equal(point.seed,meta.continuation),"续算父运行、摘要或保存点不符");
    const assessment = point.summary.mode==="seed" ? null : weatherAssessment(expected.payload,parent,point.seed);
    ensure(equal(r.weather_evaluation ?? null,assessment) && !!reference === !!assessment?.standard_history,
      "天气工况核验信息或参考输入不符");
    if (reference) {
      ensure(assessment?.standard_history && equal(reference,{weather:assessment.weather,roles:assessment.roles,parent:point}),
        "参考输入与父运行不符");
    }
  } else {
    ensure(!reference && !r.weather_evaluation,"缺少参考输入的父运行");
    if (seed) prepareWeather(expected.payload,parent,model.project_id,job.payload.metadata.benchmark.replace("bsm1_open_",""));
  }
  const {metadata:_metadata,...base} = job;
  ensure(equal(base,JSON.parse(JSON.stringify(expected))),"冻结计算输入与项目快照不符");
  const p = job.payload;
  checkOutputBudget(p.parameters,p.nodes,p.component_schema.components,p.edges,p.formula_transfers ?? []);
  const {engine:_engine,engine_version:_worker,plugin_version:_plugin,continuation:_parent,continuation_summary:_summary,...settings} = meta;
  ensure(equal(settings,solverMetadata(model.model_family,p)),"求解设置与输入不符");
  ensure(r.defaults === undefined || equal(r.defaults,defaults),"冻结输入的缺省设置不符");
  if (row.name === "run.json") {
    ensure(r.benchmark === p.metadata?.benchmark && (!r.evaluation ||
      (!meta.continuation && equal(r.evaluation,steadyEvaluation(p)))), "运行核验信息与输入不符");
  }
}

function transform(files, {sourceId,sourceOwner,targetId,owner,legacy=false,exporting=false}) {
  const out = new Members(), used = new Set(), drafts = new Set(), scenarios = new Map(), runs = new Map();
  const summary = {drafts:0,scenarios:0,runs:0,results:0};
  function bytes(name, sha) {
    const b = files.get(name);
    ensure(b, "缺少 "+name);
    if (sha !== undefined) ensure(hashBytes(b) === sha, name+" · 冻结摘要不匹配");
    used.add(name);
    return b;
  }
  function read(name, sha) {
    const value = parseMember(bytes(name,sha),name);
    inspect(value);
    return value;
  }
  function write(name,value) {
    const raw = jsonBytes(value);
    out.set(name,raw);
    return hashBytes(raw);
  }
  const model = read("model.json");
  const original = model?.project_id;
  ensure(typeof original === "string" && projectId.test(original) && (!sourceId || original === sourceId),"备份项目归属不符");
  validatedModel(model,original);
  model.project_id = targetId ?? original;
  write("model.json",model);
  let source = sourceOwner;
  function checkOwner(user) {
    ensure(typeof user === "string" && user.length > 0 && user.length <= 256, "缺少记录归属");
    source ??= user;
    ensure(user === source && (!legacy || user !== portableOwner),"会话归属不符或缺少 Lite 清单");
  }
  for (const file of files.keys()) {
    if (draftName.test(file)) located(file, () => {
      const draft = read(file);
      checkOwner(draft.owner);
      ensure(draft.project_id === original && !drafts.has(draft.node_id),"草稿归属不符或设备重复");
      drafts.add(draft.node_id);
      write(file,portableDraft(model,file,draft,owner));
    });
    const [group,id,name] = file.split("/");
    if (group === "runs" && name === "run.json") runs.set(id,{id,dir:group+"/"+id+"/",name});
    if (group === "scenarios" && name === "scenario.json") scenarios.set(id,{id,dir:group+"/"+id+"/",name});
  }
  summary.drafts = drafts.size;
  summary.runs = runs.size;
  summary.scenarios = scenarios.size;
  const names = new Set();
  function load(row) {
    const {dir,id,name} = row;
    const r = row.record = read(dir+name);
    fields(r,name === "scenario.json" ? scenarioKeys : runKeys,"记录");
    checkOwner(r.owner);
    ensure(r.model_id === original && r.source_revision <= model.revision && typeof r.model_sha256 === "string" && typeof r.job_sha256 === "string" &&
      Number.isFinite(Date.parse(r.created_at)), "记录的项目、日期或摘要无效");
    row.model = validatedModel(read(dir+"model.snapshot.json",r.model_sha256),original);
    row.job = read(dir+"job.json",r.job_sha256);
    ensure(row.job.context?.requested_by === r.owner,"计算任务归属不符");
    if (r.reference_input_sha256 !== undefined) row.reference = read(dir+"reference-input.json",r.reference_input_sha256);
    if (name === "scenario.json") {
      ensure(r.scenario_id === id && typeof r.name === "string" && r.name.trim() === r.name &&
        r.name.length > 0 && r.name.length <= 80 && !/\p{Cc}/u.test(r.name) && !names.has(r.name),"工况 ID 或名称无效、重复");
      names.add(r.name);
    } else {
      if (r.scenario) fields(r.scenario,["id","name","source_run_id"],"命名工况引用");
      ensure(terminal.includes(r.status),"任务尚未结束或状态无效，请在计算结束后备份");
      ensure(r.run_id === id && r.job_id === row.job.job_id && r.job_id === "job_"+id &&
        (r.compute_revision ?? r.source_revision) === computeRevision(row.model) &&
        r.plugin_version === row.job.metadata?.plugin_version && r.worker_version === row.job.metadata?.engine_version &&
        r.transport_audit === row.job.metadata?.transport_audit && equal(r.continuation,continuationRecord(row.job).continuation),
        "运行 ID、版本、父运行或核验设置不符");
    }
    return row;
  }

  function parentData(row) {
    const seed = row.job.metadata?.continuation ?? row.job.payload?.metadata?.seed;
    if (!seed) return;
    const parent = runs.get(seed.run_id);
    ensure(parent,"缺少父运行 "+seed.run_id);
    visit(parent);
    ensure(parent.artifact,"父运行没有已核验结果 "+seed.run_id);
    const file = parent.dir+"artifacts/"+parent.artifact.object_key;
    return {record:parent.record,job:parent.job,model:parent.model,artifact:parent.artifact,weatherReference:parent.weatherReference,
      series:parseMember(files.get(file),file)};
  }
  function rewriteSeed(seed) {
    const r = runs.get(seed.run_id).next;
    Object.assign(seed,{job_sha256:r.job_sha256,model_sha256:r.model_sha256});
    if ("result_sha256" in seed) seed.result_sha256 = r.result_sha256;
  }
  function visit(row) {
    if (row.next) return;
    located((row.name === "run.json" ? "运行 " : "工况 ")+row.id,()=>{
      ensure(!row.visiting,"父运行引用成环");
      row.visiting = true;
      load(row);
      const {dir,name,record:r,model:snapshot,job} = row;
      const parent = parentData(row);
      verifiedJob(row,parent);
      const copy = structuredClone(job);
      copy.context.requested_by = owner;
      if (copy.metadata.continuation) rewriteSeed(copy.metadata.continuation);
      if (copy.payload.metadata?.seed) rewriteSeed(copy.payload.metadata.seed);
      const next = {run_id:r.run_id, owner, model_id:model.project_id,source_revision:r.source_revision,
        model_sha256:write(dir+"model.snapshot.json",{...snapshot,project_id:model.project_id}),
        job_sha256:write(dir+"job.json",copy),engine:r.engine,time_limit_sec:r.time_limit_sec,created_at:r.created_at,
        defaults:r.defaults ?? [],...(r.weather_evaluation && {weather_evaluation:r.weather_evaluation})};
      if (row.reference) {
        const ref = structuredClone(row.reference);
        rewriteSeed(ref.parent.seed);
        next.reference_input_sha256 = write(dir+"reference-input.json",ref);
      }
      if (name === "scenario.json") {
        Object.assign(next,{scenario_id:r.scenario_id,name:r.name});
      } else {
        for (const key of ["status","finished_at","compute_revision","worker_version","plugin_version","job_id",
          "transport_audit","evaluation","benchmark","scenario","exit_code","sim_batch_id","case_id","effective_input_sha256"]) if (key in r) next[key] = r[key];
        if (copy.metadata.continuation) next.continuation = continuationRecord(copy).continuation;
        if (r.status === "succeeded") {
          ensure(typeof r.result_sha256 === "string" && r.exit_code === 0,"缺少成功回执");
          const result = read(dir+"result.json",r.result_sha256);
          ensure(result.status === "succeeded","成功状态与回执不符");
          next.output = verifyFrozenResult(null,r,result,false,{
            snapshot:files.get(dir+"model.snapshot.json"),input:files.get(dir+"job.json")
          },artifact=>{
            row.artifact = artifact;
            const entry = dir+"artifacts/"+artifact.object_key;
            const data = bytes(entry);
            ensure(data.length === artifact.size_bytes && artifact.checksum === "sha256:"+hashBytes(data),
              "时间序列大小或 SHA-256 不匹配");
            out.set(entry,data);
            const series = parseMember(data,entry);
            inspect(series);
            return series;
          });
          ensure((!r.transport_audit || next.output.transport_passed === true) &&
            (!r.output || (r.output.artifact_sha256 === next.output.artifact_sha256 &&
              r.output.points === next.output.points && r.output.object_key === next.output.object_key)), "输运核验或保存点摘要不符");
          if (result.data?.transport_audit) result.data.transport_audit.job_sha256 = next.job_sha256;
          if (result.data?.weather_reference) {
            ensure(row.reference,"天气核验缺少参考输入");
            row.weatherReference = result.data.weather_reference;
            result.data.weather_reference.input_sha256 = next.reference_input_sha256;
          }
          next.result_sha256 = write(dir+"result.json",result);
          summary.results++;
        } else {
          // A failed or interrupted run keeps its frozen inputs, never its files from a partial solve.
          if (!exporting && !legacy) ensure(!r.output && !r.result_sha256,"失败任务不能附带结果");
          next.error = {code:"NO_VERIFIED_RESULT",message:"原运行未成功，已保留冻结输入"};
          if (legacy) for (const key of [dir+"result.json",dir+"artifacts/jobs/job_"+r.run_id+"/time_series.json"])
            if (files.has(key)) used.add(key);
        }
      }
      row.next = next;
      write(dir+name,next);
    });
  }
  for (const row of [...runs.values(),...scenarios.values()]) visit(row);
  function sameInput(a,b) {
    const payload = job => ({...job.payload,simulation_input_id:null});
    ensure(equal(payload(a.job),payload(b.job)) && equal(a.job.metadata.continuation,b.job.metadata.continuation) &&
      a.record.engine === b.record.engine && a.record.time_limit_sec === b.record.time_limit_sec &&
      a.record.reference_input_sha256 === b.record.reference_input_sha256,
    "工况 "+a.id+" 与运行 "+b.id+" 的冻结输入冲突");
  }
  const bySource = new Map();
  for (const row of scenarios.values()) {
    const id = row.record.run_id;
    const run = runs.get(id);
    if (run) sameInput(row,run);
    else if (bySource.has(id)) {
      const previous = bySource.get(id);
      ensure(row.record.job_sha256 === previous.record.job_sha256 && row.record.model_sha256 === previous.record.model_sha256,
        "工况 "+row.id+" 与工况 "+previous.id+" 引用了不同的预检输入 · "+id);
    } else bySource.set(id,row);
  }
  for (const row of runs.values()) {
    const ref = row.record.scenario;
    if (!ref) continue;
    const scenario = scenarios.get(ref.id);
    ensure(scenario && scenario.record.name === ref.name && scenario.record.run_id === ref.source_run_id,
      "运行 "+row.id+" 引用的工况不存在或不符 · "+ref.id);
    sameInput(scenario,row);
  }
  // Batch inputs are already in the member runs. Verify their original links
  // before rebinding the project and owner, then reseal the three index files.
  const linked=new Set();
  for (const name of files.keys()) {
    if (!name.startsWith("batches/") || !name.endsWith("/manifest.json")) continue;
    const id=name.split("/")[1], dir="batches/"+id+"/";
    located("批次 "+id,()=>{
      const manifest=read(name);
      checkOwner(manifest.owner);
      verifyManifest(manifest,id,source,original);
      const progress=verifiedProgress(manifest,read(dir+"progress.json"));
      ensure(finishedBatches.has(progress.state),"请在整批结束后备份");
      ensure(manifest.engine==="numpy" && manifest.time_limit_sec<=600 && manifest.total===manifest.plan.rows.length,
        "批次引擎、时限或行数不符");
      const base=read(dir+"base.json",manifest.base_sha256);
      ensure(equal(manifest.base,baseIdentity(base)), "批次基准摘要错误");
      validatedModel(base,original);
      const table=expandTable(base,manifest.plan);
      ensure(contentHash(table.targets)===contentHash(manifest.targets) && contentHash(table.column_summary)===contentHash(manifest.column_summary),"批次列与基准不符");
      for (const [i,row] of progress.rows.entries()) {
        if (!row.run_id) continue;
        const member=runs.get(row.run_id);
        ensure(member && !linked.has(row.run_id),"批次成员缺失或重复");
        const {record,next,model:snapshot,job}=member;
        checkMember(manifest,i,record);
        ensure(row.status===record.status && row.result_sha256===record.result_sha256 &&
          equal(applyRow(base,table,manifest.plan.rows[i]),snapshot) &&
          effectiveInputHash(snapshot,job)===record.effective_input_sha256,"试算行与冻结输入或回执不符");
        linked.add(row.run_id);
        Object.assign(manifest.inputs[i],{model_sha256:next.model_sha256,job_sha256:next.job_sha256});
        if (next.result_sha256) row.result_sha256=next.result_sha256;
        else delete row.result_sha256;
      }
      base.project_id=model.project_id;
      const base_sha256=write(dir+"base.json",base);
      const next=seal({...manifest,owner,project_id:model.project_id,base_sha256,base:baseIdentity(base),
        base_bytes:jsonBytes(base).length});
      write(name,next);
      progress.plan_sha256=next.plan_sha256;
      delete progress.dsh_job_id;
      write(dir+"progress.json",{...progress,sha256:contentHash(progress)});
      summary.batches=(summary.batches??0)+1;
    });
  }
  for (const {record:r} of runs.values()) {
    if (r.sim_batch_id!==undefined || r.case_id!==undefined || r.effective_input_sha256!==undefined)
      ensure(linked.has(r.run_id),"运行所属的批次缺失或无法核对");
  }
  for (const name of files.keys()) ensure(used.has(name),"缺少所属记录或存在多余文件 · "+name);
  return {files:out, model, summary};
}

export function createBackup(folder, format="zip", options={}) {
  const files = readProject(folder);
  const data = transform(files,{...options,owner:portableOwner,exporting:true});
  return {bytes:encodeBackup(data.files,data.model.project_id,format),summary:data.summary};
}

export async function inspectBackup(bytes, owner, targetId="p_"+randomUUID()) {
  const {files,manifest} = await decodeBackup(bytes);
  const data = transform(files,{sourceId:manifest?.project_id,sourceOwner:manifest ? portableOwner : undefined,
    legacy:!manifest,targetId,owner});
  const {editor:g,revision,model_family} = data.model;
  const clarifier = ["clarifier_1d","clarifier_3x3"].includes(g.metadata?.template_source);
  return {files:data.files, preview:{name:g.name, nodes:g.nodes.map(n=>({id:n.id,type:n.type,
    label:String(n.data.label || n.id),...(clarifier && {position:n.position})})),
    edges:g.edges.map(e=>({id:e.id,source:e.source,target:e.target,kind:e.data?.kind ?? "hydraulic"})),
    bsm1_open_steady:model_family === "bsm1_open_steady",
    backup:{...data.summary,revision,model_family,source:manifest ? "Lite "+manifest.plugin_version : "兼容备份 v1（无 Lite 清单）",
      project_id:manifest?.project_id ?? parseMember(files.get("model.json"),"model.json").project_id,
      created_at:manifest?.created_at}}};
}
