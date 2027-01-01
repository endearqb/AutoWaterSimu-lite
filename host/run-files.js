import { isDeepStrictEqual } from "node:util";
import { withinSolverRange, solverUnit, freezeClasses, validateClasses } from "../shared/intensive.js";
import { componentFields, componentMeasures } from "../shared/document.js";
import fs from "node:fs";
import { verifyDiagnostics } from "./run-diagnostics.js";
import path from "node:path";
import { digest, Fault, writeJson } from "./projects.js";
import { canBranchFromDry } from "./bsm1-weather.js";
import { bsm1Comparison, isBsm1 } from "./bsm1.js";
import validators from "../lib/contracts.cjs";
const { validateContract } = validators;
export const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function checked(file) {
  if (fs.realpathSync(file) !== file)
    throw new Fault("ARTIFACT_INVALID", 422, "运行文件路径不安全");
  return file;
}
export function readBytes(file, max) {
  const stat = fs.statSync(checked(file));
  if (!stat.isFile() || stat.size > max)
    throw new Fault("ARTIFACT_INVALID", 422, "文件类型或大小无效");
  return fs.readFileSync(file);
}
export function readJSON(file, max = 1048576) {
  const bytes = readBytes(file, max);
  try {
    return JSON.parse(bytes);
  } catch {
    throw new Fault("ARTIFACT_INVALID", 422, path.basename(file) + " 无法解析");
  }
}
export function changeStamp(stat) {
  return [stat.dev,stat.ino,stat.mode,stat.size,stat.ctimeNs,stat.mtimeNs].join(".");
}
export function fileStamp(file) {
  try { return changeStamp(fs.lstatSync(file,{bigint:true})); }
  catch { return null; }
}
// A temporarily unreadable file is not evidence of a broken result.
export function unavailableEvidence(error) {
  if (["EACCES","EPERM","EBUSY","EMFILE","ENFILE","EIO","ETIMEDOUT"].includes(error.code))
    return new Fault("RESULT_UNAVAILABLE",503,"暂时无法读取运行证据，请检查访问权限和存储后重试");
}
export function ownedRecord(dir,id,owner,modelId) {
  const r=readJSON(path.join(dir,"run.json"));
  if (!r || r.owner!==owner || r.run_id!==id || r.model_id!==modelId) throw new Fault("RUN_NOT_FOUND",404);
  return r;
}
export function ownedRun(base, entry, id) {
  const missing = () => new Fault("RUN_NOT_FOUND",404);
  if (typeof id !== "string" || !uuid.test(id)) throw missing();
  const dir = path.join(base,id);
  if (!fs.existsSync(dir)) throw missing();
  const r = readJSON(path.join(checked(dir),"run.json"));
  if (!r || r.owner !== entry.sessionId || r.run_id !== id) throw missing();
  return {dir,r};
}

export function readVerified({dir,r}, cache) {
  if (r.status !== "succeeded")
    throw new Fault(r.error?.code === "ARTIFACT_INVALID" ? "ARTIFACT_INVALID" : "RESULT_UNAVAILABLE",
      422, r.run_id + " · " + r.status + " · " + (r.error?.message ?? "需要已成功的运行"));
  try {
    return verifySaved(dir, r, true, cache);
  } catch (e) {
    throw new Fault("ARTIFACT_INVALID",422,r.run_id + " · " + e.message);
  }
}

export const jsonBytes = (value) =>
  Buffer.from(JSON.stringify(value, null, 2) + "\n");
// Match the serialized files that reopening a run and creating a scenario must read.
export const frozenByteLimit = 8 * 1024 * 1024;
export function frozenDigest(value) {
  const bytes = jsonBytes(value);
  if (bytes.length > frozenByteLimit)
    throw new Fault("INPUT_TOO_LARGE", 422, "项目快照或计算输入超过 8 MiB，请减少时序数据后重新预检");
  return digest(bytes);
}
export const saveRecord = (dir, rec) =>
  writeJson(path.join(checked(dir), "run.json"), rec);
function insist(value, message) {
  if (!value) throw new Fault("ARTIFACT_INVALID", 422, message);
}
function frozenInputs(dir, record) {
  const snapshot = readBytes(path.join(dir, "model.snapshot.json"), frozenByteLimit);
  const input = readBytes(path.join(dir, "job.json"), frozenByteLimit);
  insist(digest(snapshot) === record.model_sha256 && digest(input) === record.job_sha256, "冻结输入摘要错误");
  return {snapshot, input};
}
function artifactBytes(dir, artifact) {
  const raw = readBytes(path.join(dir, "artifacts", artifact.object_key), 64 * 1024 * 1024);
  insist(raw.length === artifact.size_bytes && "sha256:" + digest(raw) === artifact.checksum, "产物大小或 SHA-256 不匹配");
  return raw;
}
export function verifyResult(dir, record, result, includeSeries = false) {
  return verifyFrozenResult(dir, record, result, includeSeries, frozenInputs(dir, record));
}
function verifyClassification(model, job) {
  const p=job.payload, schema=p.component_schema;
  const authored=model.editor?.metadata?.component_schema?.quantity_classes;
  if (model.schema_version!=="aw_project.v2" && model.editor?.schema_version!=="canvas_graph.v2" && authored===undefined &&
      schema.quantity_classes===undefined && p.schema_version!=="simulation_input.v2") return;
  insist(model.schema_version==="aw_project.v2" && model.editor.schema_version==="canvas_graph.v2" && authored &&
    p.schema_version==="simulation_input.v2" && job.metadata?.engine==="numpy" && job.metadata.transport_audit===1,
    "强度量项目、冻结版本或重放要求不符");
  validateContract("simulation_input",p);
  const fields=componentFields(model.editor);
  validateClasses(model.editor.metadata.component_schema,fields,message=>insist(false,message));
  insist(isDeepStrictEqual(freezeClasses(authored),schema.quantity_classes) &&
    isDeepStrictEqual(fields.map(f=>f.key),schema.components), "强度量声明与冻结输入不符");
  const fluxUnits=Object.fromEntries(fields.filter(f=>!Object.hasOwn(authored,f.key))
    .map(f=>[f.key,componentMeasures(model.editor,f.key).flux]));
  insist(isDeepStrictEqual(schema.flux_units,fluxUnits),"物料通量单位与冻结组分不符");
  for (const [key,f] of Object.entries(authored)) {
    insist(schema.units[key]===solverUnit(f) && schema.authored_units[key]===f.unit &&
      !Object.hasOwn(schema.flux_units ?? {},key) && p.nodes.every(n=>withinSolverRange(f,n.initial_concentrations[key])),
      key+" 冻结单位或初值不符");
  }
}

export function continuationRecord(job) {
  const {continuation, continuation_summary} = job.metadata ?? {};
  return continuation ? {continuation:{...continuation,...continuation_summary}} : {};
}

export function verifyFrozenResult(dir, record, result, includeSeries, {snapshot, input}, readSeries) {
  const job = JSON.parse(input);
  const model = JSON.parse(snapshot);
  verifyClassification(model,job);
  validateContract("compute_result", result);
  insist(
    result.job_id === job.job_id &&
      job.job_id === record.job_id &&
      result.job_type === job.job_type,
    "回包任务身份错误",
  );
  const diagnostics = verifyDiagnostics(job, result);
  if (result.status !== "succeeded") {
    insist(result.artifacts.length === 0, "失败回执不应包含可用产物");
    return;
  }
  if (job.metadata?.engine || record.engine) {
    const { engine, engine_version } = job.metadata ?? {};
    const audit = result.runtime_audit;
    insist(engine === record.engine && ["numpy", "worker"].includes(engine) &&
      audit.worker_version === engine_version && audit.fallback_used === false &&
      (engine === "worker" ? audit.engine !== "numpy" :
        audit.engine === "numpy" && audit.device === "cpu" && audit.dtype === "float64"),
      "引擎回执与冻结输入不符");
  }
  if (job.payload.formula_transfers?.length || job.job_type === "simulation.asm1.v1" && record.engine === "numpy") {
    const family = job.payload.runtime_options.model_family ?? "material_balance";
    insist(record.engine === "numpy" && result.runtime_audit.adapter_validation_mode === "strict" &&
      result.runtime_audit.model_runs.some(m => m.model_key === family && m.job_id === job.job_id),
      "缺少反应或传质模型执行记录");
  }
  if (job.job_type === "simulation.udm.v1")
    insist(
      result.runtime_audit?.adapter_validation_mode === "strict" &&
        result.runtime_audit?.fallback_used === false &&
        result.runtime_audit?.model_runs?.some(
          (m) => m.model_key === "udm" && m.job_id === job.job_id,
        ),
      "缺少严格 UDM 执行记录",
    );
  if (isBsm1(job.payload))
    insist(job.metadata.solver === "BDF" && result.summary.solver_method === "BDF" && result.summary.nfev > 0,
      "缺少 BSM1 开环积分记录");
  insist(result.artifacts.length === 1, "需要唯一的时间序列");
  const a = result.artifacts[0];
  validateContract("artifact", a);
  insist(
    a.job_id === job.job_id &&
      a.artifact_type === "material_balance.time_series" &&
      a.content_type === "application/json" &&
      a.storage_provider === "local_fs" &&
      a.object_key === "jobs/" + job.job_id + "/time_series.json",
    "产物身份、类型或路径无效",
  );
  const series = readSeries ? readSeries(a) : JSON.parse(artifactBytes(dir, a));
  validateContract("material_balance_time_series", series);
  const t = series.timestamps,
    p = job.payload,
    steps = p.parameters.steps_per_hour;
  insist(
    series.job_id === job.job_id &&
      series.job_type === job.job_type &&
      t.length === 1 + steps * p.parameters.hours &&
      t.every(
        (v, i) =>
          Number.isFinite(v) &&
          (!i || v > t[i - 1]) &&
          // Upstream uses torch.linspace on a float32 grid.
          Math.abs(v - i / steps) <=
            Math.min(0.25 / steps, Math.max(1e-6, (2 ** -22 * i) / steps)),
      ),
    "时间轴或内部任务身份无效",
  );
  function checkRows(rows, ids, fields) {
    insist(Object.keys(rows).length === ids.length, "对象数量不匹配");
    for (const id of ids) {
      const row = Object.hasOwn(rows, id) && rows[id];
      insist(row, "缺少 " + id);
      for (const k of fields)
        insist(Object.hasOwn(row, k) && Array.isArray(row[k]), id + "." + k);
      for (const v of Object.values(row))
        if (Array.isArray(v))
          insist(
            v.length === t.length && v.every(Number.isFinite),
            id + " 时间序列长度或值错误",
          );
    }
  }
  checkRows(
    series.node_data,
    p.nodes.map((n) => n.node_id),
    ["volume", ...p.component_schema.components],
  );
  checkRows(
    series.edge_data,
    p.edges.map((e) => e.edge_id),
    ["flow_rate"],
  );
  if (job.metadata?.grid_accuracy) {
    const floor = -Math.max(10 * diagnostics.local_tolerance, 1e-9);
    for (const row of Object.values(series.node_data)) {
      insist(row.volume.every(v => v > 0) && p.component_schema.components.every(k => row[k].every(v => v >= floor)),
        "产物含无效容积或越界浓度");
    }
  }
  if (job.metadata?.continuation) {
    for (const n of p.nodes.filter(n=>!n.is_outlet)) {
      const row = series.node_data[n.node_id];
      const near = (v,w)=>Math.abs(v-w)<=1e-12*Math.max(1,Math.abs(w));
      insist(near(row.volume[0],n.initial_volume) && p.component_schema.components.every(k=>near(row[k][0],n.initial_concentrations[k])),
        n.node_id + " 续算第 0 点与冻结输入不匹配");
    }
  }
  for (const [key,f] of Object.entries(p.component_schema.quantity_classes ?? {})) {
    for (const node of p.nodes)
      insist(series.node_data[node.node_id][key].every(v=>withinSolverRange(f,v)),node.node_id+"."+key+" 超出冻结范围");
  }
  const transferData = series.transfer_data ?? {};
  const groups = p.formula_transfers ?? [];
  insist(Object.keys(transferData).length === groups.reduce((n,g) => n+g.edges.length, 0), "传质边数量不匹配");
  for (const group of groups) {
    const fields = Object.keys(group.flux_g_h);
    for (const {edge_id} of group.edges) {
      insist(Object.hasOwn(transferData,edge_id) && Object.keys(transferData[edge_id]).length === fields.length,
        edge_id + " 的通量组分不匹配");
      checkRows({[edge_id]:transferData[edge_id]}, [edge_id], fields);
    }
  }
  const replay = result.data?.transport_audit;
  if (replay) insist(replay.job_sha256 === record.job_sha256 && replay.artifact_sha256 === a.checksum &&
    replay.points === t.length && typeof replay.passed === "boolean", "传质重放与冻结任务或时间序列不符");
  if (p.component_schema.quantity_classes && record.status==="succeeded")
    insist(replay,"缺失强度量混合重放回执");
  if (replay && p.component_schema.quantity_classes) {
    const mixing=replay.mixing_residuals, materials=replay.component_residuals ?? {};
    const units=p.component_schema.flux_units;
    insist(Object.keys(materials).length===Object.keys(units).length && Object.entries(units).every(([k,unit])=>
      materials[k]?.unit===unit && [materials[k].flux,materials[k].pair,materials[k].inventory]
        .every(x=>Number.isFinite(x) && x>=0)), "物料输运重放的组分、单位或残差不符");
    insist(mixing && Object.keys(mixing).length===Object.keys(p.component_schema.quantity_classes).length &&
      Object.keys(p.component_schema.quantity_classes).every(k=>mixing[k]?.unit===p.component_schema.units[k] &&
        [mixing[k].boundary,mixing[k].rate_per_h].every(x=>Number.isFinite(x) && x>=0) &&
        !Object.hasOwn(replay.component_residuals ?? {},k)), "缺少或错误的强度量混合重放回执");
  }
  if (job.metadata?.transport_audit) insist(job.metadata.solver === result.summary.solver_method &&
    result.summary.nfev > 0, "冻结积分方法与执行回执不符");
  const weatherReference = result.data?.weather_reference;
  if (weatherReference) insist((!record.reference_input_sha256 || weatherReference.input_sha256 === record.reference_input_sha256) &&
    job.metadata?.continuation && weatherReference.parent_run_id === job.metadata.continuation.run_id &&
    weatherReference.state_sha256 === job.metadata.continuation.state_sha256 && Array.isArray(weatherReference.curve) &&
    weatherReference.curve.length === t.length && weatherReference.curve.every(row=>Array.isArray(row) && row.length===2 && row.every(Number.isFinite)),
    "逐组分参考与冻结父点或实算时间轴不一致");
  if (includeSeries)
    return { ...(weatherReference && {weatherReference}), record, model, job, artifact: a, series, ...(replay && {replay}) };
  return {
    points: t.length,
    ...(diagnostics && {grid_accuracy: diagnostics}),
    ...(result.data?.weather_reference_error && {weather_reference_error:result.data.weather_reference_error, weather_reference_error_code:"REFERENCE_FAILED"}),
    ...(replay && { transport_passed: replay.passed }),
    ...(p.metadata?.benchmark === "bsm1_open_steady" ? { can_start_dry: bsm1Comparison({job, series}).benchmark.passed } : {}),
    ...(p.metadata?.benchmark === "bsm1_open_dry" ? { can_start_wet: canBranchFromDry({job, series}) } : {}),
    ...(["bsm1_open_rain", "bsm1_open_storm"].includes(p.metadata?.benchmark) ? { dry_parent_id: p.metadata.seed.run_id } : {}),
    artifact_sha256: a.checksum,
    object_key: a.object_key,
  };
}
// Only read-only result queries share parsed data. A changed receipt or run record
// takes the full verifier. Every hit still reads and hashes the four on-disk files.
export class VerifiedResults {
  constructor(limit = 192 * 1024 * 1024) {
    this.limit = limit;
    this.bytes = 0;
    this.entries = new Map();
  }
  get(dir, record) {
    const item = this.entries.get(dir);
    if (!item) return;
    this.entries.delete(dir);
    if (item.identity !== JSON.stringify(record)) {
      this.bytes -= item.size;
      return;
    }
    this.entries.set(dir, item);
    return item.value;
  }
  save(dir, record, value, metadataBytes) {
    const {timestamps, node_data, edge_data, transfer_data, ...metadata} = value.series;
    // Parsed numeric arrays stay resident; the file buffers do not. Charge a
    // double plus headroom per value, array/object overhead and bounded indexes.
    let size = 8192 + 4 * metadataBytes + 8 * Buffer.byteLength(JSON.stringify(metadata)) + 12 * timestamps.length;
    for (const group of [node_data, edge_data, transfer_data ?? {}]) {
      for (const [id, row] of Object.entries(group)) {
        size += 192 + 4 * id.length;
        for (const [key, column] of Object.entries(row))
          size += 192 + 4 * key.length + (Array.isArray(column) ? 12 * column.length : 4 * String(column).length);
      }
    }
    if (size > this.limit) return;
    while (this.bytes + size > this.limit) {
      const oldest = this.entries.keys().next().value;
      this.bytes -= this.entries.get(oldest).size;
      this.entries.delete(oldest);
    }
    this.entries.set(dir, { identity: JSON.stringify(record), value, size });
    this.bytes += size;
  }
}
export function verifyFailure(dir, r) {
  const bytes = readBytes(path.join(dir, "result.json"), 1048576);
  insist(digest(bytes) === r.result_sha256, "失败回执摘要错误");
  const result = JSON.parse(bytes);
  insist(result.status === "failed" && result.artifacts.length === 0, "失败回执不应包含可用产物");
  verifyResult(dir, r, result);
  const summary = result.summary;
  return {grid_accuracy:summary.grid_accuracy?.attempts ? summary.grid_accuracy : undefined,
    error:{code:"WORKER_FAILED", message:summary.error_message ?? "积分未完成",
      ...(summary.numerical_issue && {context:summary.numerical_issue})}};
}

export function failureDetails(dir,r) {
  if (!["failed","interrupted"].includes(r.status)) return {};
  const code = r.error?.code ?? (r.status==="interrupted"?"HOST_RESTARTED":"WORKER_FAILED");
  if (code==="WORKER_FAILED" && r.result_sha256) {
    try {
      const details=verifyFailure(dir,r);
      return {error:{...details.error,grid_accuracy:details.grid_accuracy}};
    } catch {return {error:{code:"ARTIFACT_INVALID"}};}
  }
  const reason=/^[A-Z_]{1,64}$/.test(code)?code:"WORKER_FAILED";
  return {error:{code:reason,message:r.status==="interrupted"?"运行中断，请核对冻结输入":"计算未完成，请查单次运行详情"}};
}

export function verifySaved(dir, r, includeSeries = false, cache) {
  const raw = readBytes(path.join(dir, "result.json"), 1048576);
  if (digest(raw) !== r.result_sha256)
    throw new Fault("ARTIFACT_INVALID", 422, "结果摘要错误");
  const frozen = frozenInputs(dir, r);
  const hit = includeSeries && cache?.get(dir, r);
  if (hit) {
    artifactBytes(dir, hit.artifact);
    return { ...hit, record: r };
  }
  const result = JSON.parse(raw);
  if (result.status !== "succeeded")
    throw new Fault("ARTIFACT_INVALID", 422, "回包未成功");
  const verified = verifyFrozenResult(dir, r, result, includeSeries, frozen);
  if (r.transport_audit && !result.data?.transport_audit)
    throw new Fault("ARTIFACT_INVALID", 422, "缺失已冻结的输运重放回执");
  if (includeSeries) cache?.save(dir, r, verified, raw.length + frozen.input.length + frozen.snapshot.length);
  return verified;
}
