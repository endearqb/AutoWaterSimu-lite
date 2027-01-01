import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import validators from "../lib/contracts.cjs";
import { isIntensive } from "../shared/intensive.js";
import { Fault, componentUnit, componentFields, zonesOf } from "../shared/document.js";
import { basisAliases, basisKey, concentrationNumerator, customMeasure, effectiveParameter, projectConcentration, quantity, reportingBasis } from "../shared/udm-units.js";
import { writeJson } from "./json-file.js";
import { udmDraftKiB } from "../shared/solver-settings.js";

const exec = promisify(execFile);
const invalid = (message) => new Fault("INVALID_UDM", 422, message);
const conflict = () =>
  new Fault(
    "DRAFT_CONFLICT",
    409,
    "草稿或项目已修改，请载入最新版本后重新预览",
  );
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
const hash = (value) => {
  const json = JSON.stringify(canonical(value)).replace(
    /[<>&\u2028\u2029]/g,
    (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  return "sha256:" + createHash("sha256").update(json).digest("hex");
};
function snapshotBody(d) {
  return {
    components: d.components.map((c) => ({
      ...c,
      label: c.name,
      is_fixed: false,
    })),
    parameters: d.parameters.map((p) => ({ ...p, label: p.name })),
    processes: d.processes,
    meta: {
      name: d.name,
      description: d.description,
      conserve_mass: d.conserve_mass,
      source: "dsh_udm",
      ...(d.schema_version && {schema_version:d.schema_version, time_conversion:d.time_conversion, definitions:d.definitions}),
    },
  };
}

export function udmReactor(model, nodeId) {
  const reactors = model.editor.nodes.filter((n) => n.type === "udm");
  const node = nodeId === undefined && reactors.length === 1
    ? reactors[0] : reactors.find((n) => n.id === nodeId);
  if (model.model_family !== "udm" || !node)
    throw invalid("请指定当前项目中的 UDM 反应池：" + (nodeId ?? "node_id"));
  return node;
}
function checkShape(candidate) {
  if (Buffer.byteLength(JSON.stringify(candidate) ?? "") > udmDraftKiB * 1024)
    throw invalid(`草稿超过 ${udmDraftKiB} KiB`);
  try {
    validators.validateContract(candidate?.schema_version === "udm_draft.v2" ? "udm_draft_v2" : "udm_draft", candidate);
  } catch (e) {
    throw invalid(e.message);
  }
}
// Only saved draft content travels with a project. Reviews, host epochs, and
// dependency snapshots never confer approval in another workspace.
export function portableDraft(model, file, draft, owner) {
  const id = udmReactor(model, draft.node_id).id;
  if (file !== "udm-draft.json" && file !== "udm-draft-" + hash(id).slice(7) + ".json")
    throw invalid("草稿文件名与节点不符");
  if (!Number.isSafeInteger(draft.revision) || draft.revision < 1 ||
      !Number.isSafeInteger(draft.base_revision) || draft.base_revision < 1 || draft.base_revision > model.revision ||
      !["agent", "human"].includes(draft.author)) throw invalid("草稿修订或作者无效");
  checkShape(draft.candidate);
  if (draft.agent_candidate != null) checkShape(draft.agent_candidate);
  return {owner, project_id:model.project_id, node_id:id, revision:draft.revision,
    base_revision:draft.base_revision, author:draft.author, candidate:draft.candidate,
    agent_candidate:draft.agent_candidate ?? null, ...(draft.discarded === true && {discarded:true}), review:null};
}
function definition(candidate) {
  return {
    name: candidate.name,
    conserve_mass: candidate.conserve_mass ?? false,
    description: candidate.description || "",
    components: candidate.components.map(({ canonical, ...row }) => row),
    parameters: candidate.parameters.map(({ override, ...row }) => row),
    processes: candidate.processes,
    ...(candidate.schema_version && {schema_version:candidate.schema_version, time_conversion:candidate.time_conversion,
      definitions:candidate.definitions}),
  };
}
export function appliedDigest(model, nodeId) {
  const ws = model.udm_workspace;
  return ws?.bindings?.[nodeId]?.applied_digest ??
    (ws?.receipt?.node_id === nodeId ? ws.receipt.digest : null);
}
function binding(candidate) {
  return {
    variable_bindings: candidate.components.map((c) => ({
      local_var: c.name,
      canonical_var: c.canonical,
    })),
    parameter_overrides: Object.fromEntries(
      candidate.parameters
        .filter((p) => p.override != null)
        .map((p) => [p.name, p.override]),
    ),
  };
}
export function appliedCandidate(model, nodeId) {
  const ws = model.udm_workspace;
  if (!ws) return null;
  if (ws.schema_version !== "aw_udm_workspace.v1")
    throw invalid("未知 UDM 工作区版本");
  const node = udmReactor(model, nodeId),
    b = ws.bindings?.[node.id];
  if (!b) return null;
  const version = ws.versions?.find(
    (v) => v.model_id === b?.model_id && v.version === b?.version,
  );
  if (
    !version ||
    version.hash !== b.hash ||
    version.hash !== hash(snapshotBody(version.definition))
  )
    throw invalid(node.id + " 绑定的模型版本或摘要无效");
  const d = version.definition;
  const candidate = {
    ...d,
    components: d.components.map((c) => ({
      ...c,
      canonical:
        b.variable_bindings.find((v) => v.local_var === c.name)
          ?.canonical_var || "",
    })),
    parameters: d.parameters.map((p) => ({
      ...p,
      override: b.parameter_overrides[p.name] ?? null,
    })),
  };
  checkShape(candidate);
  if (
    hash(binding(candidate)) !==
    hash({
      variable_bindings: b.variable_bindings,
      parameter_overrides: b.parameter_overrides,
    })
  )
    throw invalid(node.id + " 包含无法解析的变量绑定或参数覆盖");
  return candidate;
}
export function verifyImportedBindings(model) {
  const ws = model.udm_workspace;
  if (ws === undefined) return;
  if (ws?.schema_version !== "aw_udm_workspace.v1" || !Array.isArray(ws.versions) || !ws.bindings ||
      typeof ws.bindings !== "object" || Array.isArray(ws.bindings)) throw invalid("导入的 UDM 版本或绑定结构无效");
  const versions = new Set();
  for (const v of ws.versions) {
    const d = v?.definition;
    if (!d || !Array.isArray(d.components) || !Array.isArray(d.parameters) || typeof v.model_id !== "string" ||
        !Number.isSafeInteger(v.version) || v.version < 1) throw invalid("导入的 UDM 版本无效");
    checkShape({...d, components:d.components.map(c => ({...c, canonical:c.name}))});
    const key = JSON.stringify([v.model_id, v.version]);
    if (versions.has(key) || hash(snapshotBody(d)) !== v.hash) throw invalid("导入的 UDM 定义版本重复或摘要无效");
    versions.add(key);
  }
  for (const [id, b] of Object.entries(ws.bindings)) {
    if (!b || !Array.isArray(b.variable_bindings) || b.variable_bindings.some(v => !v ||
          typeof v.local_var !== "string" || typeof v.canonical_var !== "string") || !b.parameter_overrides ||
        typeof b.parameter_overrides !== "object" || Array.isArray(b.parameter_overrides) ||
        !Object.values(b.parameter_overrides).every(Number.isFinite)) throw invalid(id + " 的绑定无效");
    const c = appliedCandidate(model, id);
    if (!c || hash(c.components.map(x => x.canonical).sort()) !== hash(reactionFields(model.editor).map(f=>f.key).sort()))
      throw invalid(id + " 的组分映射与项目不一致");
    delete b.applied_digest;
    delete b.applied_draft_digest;
  }
  delete ws.receipt;
}

const reactionFields = graph => componentFields(graph).filter(f=>!isIntensive(f));
function dependencies(model, nodeId) {
  const n = udmReactor(model, nodeId);
  const fields = reactionFields(model.editor);
  return {
    "节点类型": n.type, "容积": n.data.volume ?? null,
    "组分和单位": Object.fromEntries(fields.map(f => [f.key, [f.unit, f.basis, ...(f.basis_key ? [f.basis_key] : [])]])),
    ...(model.editor.metadata?.quantity_kinds?.length && {"项目计量定义":model.editor.metadata.quantity_kinds}),
    "本池初值": Object.fromEntries(fields.map(f => [f.key, n.data[f.key] ?? null])),
    "生效绑定": model.udm_workspace?.bindings?.[nodeId] ?? null,
  };
}
export function udmRuntimeNode(model, nodeId) {
  const c = appliedCandidate(model, nodeId);
  if (!c) throw invalid((nodeId ?? "反应池") + " 尚未绑定模型，请选中该反应池，在反应模型面板确认应用");
  const n = udmReactor(model, nodeId),
    b = model.udm_workspace.bindings[n.id];
  const aliases = basisAliases(componentFields(model.editor),model.editor.metadata?.quantity_kinds);
  const extensive = c.components.filter(row => customMeasure(row.unit,aliases)?.extensive).map(row => row.name);
  const conversions = { "1/d": 1 / 24, "mg/L/d": 1 / 24 };
  const snapshot = {
    id: b.model_id,
    name: c.name,
    version: b.version,
    hash: b.hash,
    ...snapshotBody(definition(c)),
    ...(c.schema_version && {parameter_overrides:b.parameter_overrides}),
  };
  return structuredClone({
    udm_model_id: b.model_id,
    udm_model_version: b.version,
    udm_model_hash: b.hash,
    udm_model_snapshot: snapshot,
    udm_processes: c.processes,
    ...(extensive.length && {udm_inventory_variables:extensive}),
    ...(c.schema_version && {udm_definitions:c.definitions.map(({name, expr}) => ({name, expr}))}),
    udm_component_names: c.components.map((s) => s.name),
    udm_parameter_values: Object.fromEntries(
      c.parameters.map((p) => [
        p.name,
        c.schema_version ? effectiveParameter(p, c.time_conversion, aliases) : (p.override ?? p.default_value) * (conversions[p.unit] || 1),
      ]),
    ),
    udm_variable_bindings: b.variable_bindings,
  });
}
// Everything the kinetics validator reads from the project for one reactor and candidate.
// A review stays valid exactly as long as this input is unchanged.
function kineticsInput(model, candidate, nodeId) {
  const reactor = udmReactor(model, nodeId),
    keys = reactionFields(model.editor).map(f=>f.key);
  const fields = reactionFields(model.editor);
  let aliases;
  try { aliases = basisAliases(fields,model.editor.metadata?.quantity_kinds); }
  catch (e) { return {issues:[{field:"components", message:e.message}]}; }
  const volume = Number(reactor.data.volume ?? (fields.every(f => customMeasure(f.unit,aliases)?.extensive) ? 1 : NaN));
  const input = {
    candidate,
    keys,
    units: keys.map((k) => componentUnit(model.editor, k)),
    // Older projects can leave the reporting basis to the reaction binding.
    project_concentrations:Object.fromEntries(fields.map(f=>[f.key,projectConcentration(f,{allowUnspecifiedBasis:true,aliases})])),
    volume,
    initial: Object.fromEntries(fields.map(f => {
      const m = customMeasure(f.unit,aliases), value = reactor.data[f.key];
      return [f.key, value == null || value === "" ? null : m ? Number(value) * m.scale / (m.extensive ? volume : 1) : value];
    })),
  };
  if (candidate.schema_version) {
    input.quantities = {
      components: candidate.components.map(c => quantity(c.unit, c.basis, aliases)),
      bases: candidate.components.map(c => {
        const m = customMeasure(c.unit,aliases);
        return m && (!c.basis || c.basis === m.kind.label) ? m.kind.key : basisKey(c.basis,aliases);
      }),
      parameters: candidate.parameters.map(p => quantity(p.unit, "", aliases)),
      definitions: candidate.definitions.map(d => quantity(d.unit, "", aliases)),
      rates: candidate.processes.map(p => quantity(p.rate_unit, "", aliases)),
    };
    input.effective = Object.fromEntries(candidate.parameters.map(p => [p.name, effectiveParameter(p, candidate.time_conversion, aliases)]));
  } else {
    input.single_basis_units = candidate.components.map(c => ({
      basis:basisKey(c.basis, aliases), local:concentrationNumerator(c.unit, c.basis, aliases),
    }));
  }
  return {input};
}
// The validator input plus the readable dependency snapshot: a draft's review and its rebase
// requirement follow this key, not the project revision, so unrelated edits keep it valid.
function contextKey(model, nodeId, candidate) {
  let built;
  try { built = kineticsInput(model, candidate, nodeId); }
  catch (e) { built = {error:e.message}; }
  return hash([dependencies(model, nodeId), built]);
}
export async function validateKinetics(projects, model, candidate, nodeId, engine, memo, cancel) {
  const signal = AbortSignal.any([cancel, projects.udm.shutdown.signal, AbortSignal.timeout(20000)].filter(Boolean));
  signal.throwIfAborted();
  checkShape(candidate);
  udmReactor(model, nodeId);
  const runtime = projects.runtime?.() ?? { python: process.env.AW_PYTHON };
  engine ??= "numpy";
  if (engine !== "numpy") return [{ field: "processes", message: "Lite 使用 NumPy CPU 引擎" }];
  const core = fileURLToPath(new URL("../core/", import.meta.url));
  if (!runtime.python || !path.isAbsolute(runtime.python) || !fs.existsSync(runtime.python))
    throw new Fault(
      "ENV_NOT_READY",
      503,
      "草稿可保存，请在模型页准备固定版本的计算环境后校验",
    );
  const built = kineticsInput(model, candidate, nodeId);
  if (built.issues) return built.issues;
  const {input} = built;
  // Cache successes only. The key includes the exact validator input, engine and project;
  // the runtime readiness checks above still run on every call.
  const cacheKey = memo && hash([model.project_id, engine, runtime.python, input]);
  if (memo?.passed.has(cacheKey)) {
    memo.hits++;
    return [];
  }
  try {
    const validation = exec(
      runtime.python,
      [
        fileURLToPath(new URL("./udm_validate.py", import.meta.url)),
        "--stdin", engine,
      ],
      {
        cwd: core,
        signal,
        windowsHide: true,
        maxBuffer: 128 * 1024,
        env: {
          PATH: process.env.PATH,
          ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP }),
          PYTHONUTF8: "1",
          PYTHONNOUSERSITE: "1",
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONPATH: core,
        },
      },
    );
    // execFile can reject on abort before the child and its pipes have closed.
    const closed = new Promise(resolve => validation.child.once("close", resolve));
    projects.udm.children.add(closed);
    closed.then(() => projects.udm.children.delete(closed));
    const [{ stdout }] = await Promise.all([validation,
      pipeline(Readable.from([JSON.stringify(input)]), validation.child.stdin, {signal})]);
    signal.throwIfAborted();
    const issues = JSON.parse(stdout);
    if (!Array.isArray(issues) || issues.some(i => typeof i?.field !== "string" || typeof i.message !== "string"))
      throw new SyntaxError("invalid issues");
    if (memo && !issues.length) {
      if (memo.passed.size >= 256) memo.passed.delete(memo.passed.values().next().value);
      memo.passed.add(cacheKey);
    }
    return issues;
  } catch (e) {
    if (signal.aborted) {
      if (signal.reason instanceof Fault) throw signal.reason;
      if (signal.reason?.name === "TimeoutError") throw new Fault("UDM_VALIDATION_TIMEOUT",504,"表达式校验超时");
      throw new Fault("CANCELLED",409,"已取消表达式校验");
    }
    if (e instanceof SyntaxError || e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new Fault("UDM_REPORT_INVALID",422,"表达式校验回执损坏");
    throw new Fault(
      "UDM_VALIDATOR_FAILED",
      503,
      "表达式校验器未完成，请检查计算环境",
    );
  }
}
export function udmSeed(model, nodeId) {
  if (model.editor.metadata?.template_source === "udm_series" && ["R1", "R2"].includes(nodeId)) {
    const keys = reactionFields(model.editor).map(f=>f.key);
    if (["A", "B", "C"].every((key) => keys.includes(key)) && keys.length === 3) {
      const names = nodeId === "R2" ? ["C", "B", "A"] : ["A", "B", "C"];
      return {
        name: "两步一级转化", description: "", conserve_mass: true,
        components: ["S", "I", "P"].map((name, i) => ({
          name, canonical: names[i], basis: "示例质量", unit: "mg/L",
        })),
        parameters: [
          { name: "k", unit: "1/h", default_value: 0.4, override: null, source: "双池示例" },
          { name: "h", unit: "1/h", default_value: 0.1, override: null, source: "双池示例" },
        ],
        processes: [
          { name: "S_to_I", rate_expr: "k*S", stoich: { S: -1, I: 1 } },
          { name: "I_to_P", rate_expr: "h*I", stoich: { I: -1, P: 1 } },
        ],
      };
    }
  }
  const aliases = basisAliases(componentFields(model.editor),model.editor.metadata?.quantity_kinds);
  return {
    ...(aliases.registry.kinds.size && {schema_version:"udm_draft.v2",time_conversion:"compile_to_hours",definitions:[]}),
    name: model.editor.name,
    description: "",
    components: reactionFields(model.editor).map(f => ({
      name: f.key,
      canonical: f.key,
      unit: f.unit,
      basis: customMeasure(f.unit,aliases)?.kind.key ?? reportingBasis(f),
    })),
    parameters: [],
    processes: [],
  };
}
export function templateBindings(reactors) {
  const model={};
  for (const [node_id,candidate] of reactors) {
    checkShape(candidate);
    bindDefinition(model,node_id,candidate);
  }
  return model.udm_workspace;
}
function bindDefinition(model,id,c,sharedModelId) {
  const def = definition(c),
    digest = hash(snapshotBody(def));
  const ws = model.udm_workspace ?? {
    schema_version: "aw_udm_workspace.v1",
    versions: [],
    bindings: {},
  };
  const previous = ws.bindings[id],
    modelId = sharedModelId ?? previous?.model_id ?? ws.versions.find((v) => v.hash === digest)?.model_id ?? randomUUID();
  let version = ws.versions.find(
    (v) => v.model_id === modelId && v.hash === digest,
  );
  if (!version) {
    version = {
      model_id: modelId,
      version:
        Math.max(
          0,
          ...ws.versions
            .filter((v) => v.model_id === modelId)
            .map((v) => v.version),
        ) + 1,
      hash: digest,
      definition: def,
    };
    ws.versions.push(version);
  }
  ws.bindings[id] = {
    model_id: modelId,
    version: version.version,
    hash: digest,
    ...binding(c),
  };
  model.udm_workspace = ws;
  return ws.bindings[id];
}
function bindReviewed(model,draft,sharedModelId) {
  const bound = bindDefinition(model,draft.node_id,draft.candidate,sharedModelId);
  bound.applied_digest = draft.review.digest;
  model.udm_workspace.receipt = {
    digest: draft.review.digest,
    base_revision: model.revision,
    draft_revision: draft.revision,
    node_id: draft.node_id,
  };
  return bound;
}
export class UdmDrafts {
  constructor(projects) {
    this.projects = projects;
    this.epoch = randomUUID();
    this.batchSnapshots = new WeakMap();
    this.validOverrides = new Set();
    this.shutdown = new AbortController();
    this.children = new Set();
    this.checks = new Map();
  }
  async close() {
    this.shutdown.abort(new Fault("HOST_STOPPING", 503));
    await Promise.allSettled([...this.children]);
  }
  // One bounded snapshot per request. No cache survives a change on disk.
  reader(entry, model, generation) {
    const dir = path.dirname(this.projects.file(entry, model.project_id));
    const files = new Set(fs.readdirSync(dir));
    const legacy = path.join(dir, "udm-draft.json");
    let fallback;
    return id => {
      const name = "udm-draft-" + hash(id).slice(7) + ".json";
      let draft;
      if (files.has(name)) draft = this.readDraft(path.join(dir,name));
      else if (files.has("udm-draft.json")) {
        fallback ??= this.readDraft(legacy);
        if (fallback.node_id === id) draft = fallback;
      }
      return draft ? this.describe(entry,model,id,draft,generation) : null;
    };
  }
  readDraft(file) {
    if (fs.realpathSync(file) !== file) throw invalid("草稿路径无效");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  file(entry, model, nodeId) {
    const node = udmReactor(model, nodeId);
    const dir = path.dirname(this.projects.file(entry, model.project_id));
    const scoped = path.join(dir, "udm-draft-" + hash(node.id).slice(7) + ".json");
    if (fs.existsSync(scoped)) return scoped;
    const legacy = path.join(dir, "udm-draft.json");
    if (fs.existsSync(legacy)) {
      if (fs.realpathSync(legacy) !== legacy) throw invalid("草稿路径无效");
      return JSON.parse(fs.readFileSync(legacy, "utf8")).node_id === node.id ? legacy : scoped;
    }
    return model.editor.nodes.filter(n => n.type === "udm").length === 1 ? legacy : scoped;
  }
  state(entry, model, nodeId) {
    if (model.model_family !== "udm") return null;
    const file = this.file(entry, model, nodeId);
    if (!fs.existsSync(file)) return null;
    return this.describe(entry, model, nodeId, this.readDraft(file), this.projects.catalog(entry).generation);
  }
  describe(entry, model, nodeId, d, generation) {
    if (d.owner !== entry.sessionId || d.project_id !== model.project_id || d.node_id !== udmReactor(model, nodeId).id)
      throw new Fault("PROJECT_ACCESS_DENIED", 403);
    const bound = model.udm_workspace?.bindings?.[d.node_id];
    if (d.review && bound?.applied_draft_digest === d.review.digest) {
      d.candidate = appliedCandidate(model, d.node_id);
      d.review.digest = bound.applied_digest;
    }
    if (
      d.review &&
      (d.review.host !== this.epoch ||
        d.review.expires_at <= Date.now() ||
        d.review.generation !== generation) &&
      d.review.digest !== appliedDigest(model, d.node_id)
    )
      d.review = null;
    const applied = !!d.review && d.review.digest === appliedDigest(model, d.node_id);
    if (d.discarded) d.candidate = appliedCandidate(model, d.node_id) ?? d.candidate;
    // Drafts saved before context keys existed fall back to the revision they were saved at.
    const moved = d.context ? d.context !== contextKey(model, d.node_id, d.candidate) : d.base_revision !== model.revision;
    d.needs_recheck = !applied && !d.discarded && (!d.dependencies || moved || d.base_generation !== generation);
    if (d.needs_recheck) {
      const current = dependencies(model, d.node_id);
      d.dependency_changes = d.dependencies ? Object.entries(current).filter(([key, value]) => hash(value) !== hash(d.dependencies[key] ?? null))
        .map(([field, value]) => ({field, before:d.dependencies[field] ?? null, after:value})) :
        [{field:"旧草稿缺少依赖快照", before:null, after:current}];
      if (d.base_generation !== generation)
        d.dependency_changes.push({field:"项目目录版本", before:d.base_generation ?? null, after:generation});
      else if (!d.dependency_changes.length)
        d.dependency_changes.push({field:d.context ? "校验输入" : "项目修订", before:d.context ? null : d.base_revision,
          after:d.context ? null : model.revision});
      d.review = null;
    }
    return d;
  }
  resolve(entry, args) {
    const model = this.projects.current(
      entry,
      args.model_id,
      args.expected_revision,
    );
    const node = udmReactor(model, args.node_id);
    if (node.id !== args.node_id) throw invalid("请指定目标反应池");
    const draft = this.state(entry, model, node.id);
    if ((draft?.revision ?? 0) !== args.expected_draft_revision)
      throw conflict();
    return { model, node, draft };
  }
  save(entry, args, author) {
    this.shutdown.signal.throwIfAborted();
    const { model, draft } = this.resolve(entry, args);
    checkShape(args.candidate);
    if (draft?.needs_recheck && args.rebase !== true)
      throw conflict();
    const next = {
      owner: entry.sessionId,
      project_id: model.project_id,
      node_id: args.node_id,
      revision: (draft?.revision ?? 0) + 1,
      base_revision: model.revision,
      base_generation: this.projects.catalog(entry).generation,
      dependencies: dependencies(model, args.node_id),
      context: contextKey(model, args.node_id, args.candidate),
      author,
      agent_candidate:
        author === "agent"
          ? args.candidate
          : draft?.agent_candidate ??
            (draft?.author === "agent" ? draft.candidate : null),
      candidate: args.candidate,
      review: null,
    };
    this.cancelCheck(entry, args.node_id);
    writeJson(this.file(entry, model, args.node_id), next);
    return next;
  }
  cancelCheck(entry, id) {
    this.checks.get(JSON.stringify([entry.sessionId,id]))?.abort(conflict());
  }
  async preview(entry, args, cancel) {
    const scope = this.projects.scope(entry);
    const key = JSON.stringify([entry.sessionId, args.node_id]);
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal, this.shutdown.signal, cancel].filter(Boolean));
    signal.throwIfAborted();
    this.cancelCheck(entry, args.node_id);
    this.checks.set(key, controller);
    try {
      return await this.checkDraft(entry, args, signal, scope);
    } finally {
      if (this.checks.get(key) === controller) this.checks.delete(key);
    }
  }
  async checkDraft(entry, args, signal, scope) {
    const { model, draft } = this.resolve(entry, args);
    if (!draft || draft.needs_recheck) throw conflict();
    const generation = this.projects.catalog(entry).generation;
    const issues = await validateKinetics(
      this.projects,
      model,
      draft.candidate,
      args.node_id, undefined, {passed:this.validOverrides, hits:0}, signal,
    );
    signal.throwIfAborted();
    this.projects.assertScope(entry, scope);
    this.resolve(entry, args);
    if (generation !== this.projects.catalog(entry).generation)
      throw conflict();
    const review = {
      digest: this.reviewDigest(model, draft, generation),
      definition_hash: hash(snapshotBody(definition(draft.candidate))),
      generation,
      host: this.epoch,
      expires_at: Date.now() + 600000,
      issues,
    };
    const reviewed = { ...draft, review };
    writeJson(this.file(entry, model, args.node_id), reviewed);
    return reviewed;
  }
  // A review covers the exact validator input, not the project revision: binding other pools,
  // moving nodes or editing unrelated data leaves it valid, any change this pool depends on does not.
  reviewDigest(model, draft, generation) {
    return hash([
      model.project_id,
      generation,
      draft.node_id,
      draft.revision,
      draft.candidate,
      contextKey(model, draft.node_id, draft.candidate),
      this.epoch,
    ]);
  }
  apply(entry, args) {
    const current = this.projects.read(entry);
    const last = current.udm_workspace?.receipt;
    if (
      last &&
      current.project_id === args.model_id &&
      last?.digest === args.digest &&
      last?.base_revision === args.expected_revision &&
      last?.draft_revision === args.expected_draft_revision &&
      last?.node_id === args.node_id
    )
      return current;
    const { model, draft } = this.resolve(entry, args);
    if (
      !draft ||
      draft.needs_recheck ||
      !draft.review?.digest ||
      draft.review.digest !== args.digest ||
      this.reviewDigest(
        model,
        draft,
        this.projects.catalog(entry).generation,
      ) !== args.digest ||
      draft.review.issues.length
    )
      throw conflict();
    bindReviewed(model, draft);
    return this.projects.commit(entry, model, [], true);
  }
  reviewedTargets(entry, model, generation, targets) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 32 ||
        new Set(targets.map(t => t?.node_id)).size !== targets.length)
      throw invalid("请选择 1–32 个不同的反应池");
    return targets.map(t => {
      if (!t || Object.keys(t).some(k => !["node_id","expected_draft_revision"].includes(k))) throw invalid("目标反应池字段无效");
      const {draft} = this.resolve(entry,{model_id:model.project_id, expected_revision:model.revision, ...t});
      if (!draft?.review || draft.needs_recheck || draft.review.issues.length ||
          draft.review.digest !== this.reviewDigest(model,draft,generation) || draft.review.expires_at <= Date.now())
        throw new Fault("DRAFT_CONFLICT",409,t.node_id + (draft?.needs_recheck ? " 的依赖已变化，核对 dependency_changes 后以 rebase=true 重存并校验" :
          draft?.review?.issues.length ? " 的草稿校验未通过" : " 需要重新校验"), {node_id:t.node_id});
      return draft;
    });
  }
  previewBindings(entry, args, source = "workbench") {
    const model = this.projects.current(entry,args.model_id,args.expected_revision);
    const generation = this.projects.catalog(entry).generation;
    if (generation !== args.expected_generation) throw conflict();
    const drafts = this.reviewedTargets(entry,model,generation,args.targets);
    if (new Set(drafts.map(d => d.review.definition_hash)).size !== 1)
      throw invalid("所选反应池的定义版本不同，请分别审阅");
    const rows = [];
    let sharedId;
    for (const draft of drafts) {
      const b = bindReviewed(model,draft,sharedId);
      sharedId = b.model_id;
      rows.push({node_id:draft.node_id, draft_revision:draft.revision, name:draft.candidate.name,
        ...b, parameter_units:Object.fromEntries(draft.candidate.parameters.map(p => [p.name,p.unit]))});
    }
    const proposal = this.projects.registerProposal(entry,model,{changes:[], generation, binding_batch:rows},source);
    this.batchSnapshots.set(proposal,model.udm_workspace);
    return proposal;
  }
  overrideDraft(entry, model, id) {
    const draft = this.state(entry, model, id);
    if (draft && !draft.discarded && (!draft.review || draft.review.digest !== appliedDigest(model, id)))
      throw new Fault("DRAFT_CONFLICT", 409, id + " 有未应用草稿，请先处理该池草稿", {node_id:id});
    return draft?.revision ?? 0;
  }
  overrideStamp(entry,model,id) {
    return {revision:this.overrideDraft(entry, model, id), dependencies:hash(dependencies(model,id))};
  }
  async previewOverrides(entry, args, source = "workbench", cancel) {
    const scope = this.projects.scope(entry);
    const signal = AbortSignal.any([scope.signal, this.shutdown.signal, cancel].filter(Boolean));
    signal.throwIfAborted();
    const current = () => this.projects.current(entry, args.model_id, args.expected_revision);
    const model = current(), ws = model.udm_workspace;
    const previousProposal = this.projects.latest.get(entry.sessionId);
    const reference = appliedCandidate(model, args.node_id);
    if (!args.node_id || !reference) throw invalid("请选择已绑定版本的参考池");
    if (args.expected_generation !== this.projects.catalog(entry).generation) throw conflict();
    const requested = args.overrides;
    if (!requested || typeof requested !== "object" || Array.isArray(requested) || !Object.keys(requested).length)
      throw invalid("请选择要覆盖的参数");
    const names = new Set(reference.parameters.map(p => p.name));
    for (const [key, value] of Object.entries(requested))
      if (!names.has(key) || (value !== null && !Number.isFinite(value))) throw invalid("参数或覆盖值无效：" + key);
    const zone = args.zone_id === undefined ? null : zonesOf(model.editor).find(z => z.id === args.zone_id);
    if (args.zone_id !== undefined && !zone) throw invalid("分区不存在：" + args.zone_id);
    const version = ws.bindings[args.node_id];
    const selected = Object.entries(ws.bindings).filter(([id,b]) => (!zone || zone.node_ids.includes(id)) &&
      b.model_id === version.model_id && b.version === version.version && b.hash === version.hash);
    if (!selected.length) throw invalid("分区内没有绑定此版本的反应池");
    const rows = [], stamps = new Map();
    const memo = {passed:this.validOverrides, hits:0};
    for (const [id] of selected) {
      const candidate = appliedCandidate(model, id);
      const changes = [];
      for (const p of candidate.parameters) {
        if (!Object.hasOwn(requested, p.name)) continue;
        const before = p.override ?? null, after = requested[p.name];
        if (before === after) continue;
        changes.push({name:p.name, before, after, default_value:p.default_value, unit:p.unit});
        p.override = after;
      }
      if (!changes.length) continue;
      stamps.set(id,this.overrideStamp(entry,model,id));
      const issues = await validateKinetics(this.projects, model, candidate, id, undefined, memo, signal);
      signal.throwIfAborted();
      this.projects.assertScope(entry, scope);
      if (issues.length) throw new Fault("INVALID_UDM", 422, id + " · " + issues[0].message, {node_id:id, issues});
      rows.push({node_id:id, changes});
    }
    if (!rows.length) throw invalid("所选反应池已经使用这些覆盖值");
    const latest = current();
    if (this.projects.latest.get(entry.sessionId) !== previousProposal)
      throw new Fault("PROPOSAL_SUPERSEDED",409,"校验期间已生成另一条提案，请重新预览");
    this.checkOverrideDrafts(entry, latest, args.expected_generation, stamps);
    const proposal = this.projects.registerProposal(entry, model, {changes:[], generation:args.expected_generation,
      override_batch:rows, selection:{model_id:version.model_id, version:version.version, hash:version.hash,
        zone_id:zone?.id ?? null, matched:selected.length, validated:rows.length-memo.hits, reused:memo.hits}}, source);
    this.batchSnapshots.set(proposal, {stamps, members:new Set(selected.map(([id]) => id))});
    return proposal;
  }
  checkOverrideDrafts(entry, model, generation, stamps) {
    if (!stamps || this.projects.catalog(entry).generation !== generation) throw conflict();
    for (const [id, stamp] of stamps)
      if (this.overrideDraft(entry, model, id) !== stamp.revision)
        throw new Fault("DRAFT_CONFLICT", 409, id + " 草稿已改变，请重新预览", {node_id:id});
  }
  staleOverride(entry, proposal) {
    const model = this.projects.read(entry), snapshot = this.batchSnapshots.get(proposal);
    const {model_id, version, hash:definitionHash, zone_id} = proposal.selection;
    const zone = zonesOf(model.editor).find(z => z.id === zone_id);
    const current = new Set(Object.entries(model.udm_workspace?.bindings ?? {}).filter(([id,b]) =>
      b.model_id === model_id && b.version === version && b.hash === definitionHash &&
      (zone_id === null || zone?.node_ids.includes(id))).map(([id]) => id));
    const changed = new Set();
    if (snapshot) {
      for (const id of snapshot.members) if (!current.has(id)) changed.add(id);
      for (const id of current) if (!snapshot.members.has(id)) changed.add(id);
      for (const [id, stamp] of snapshot.stamps)
        if (current.has(id) && hash(dependencies(model,id)) !== stamp.dependencies) changed.add(id);
    }
    const ids = [...changed];
    return new Fault("REVISION_CONFLICT",409, ids.length ? "批量覆盖涉及的反应池已变化：" + ids.slice(0,8).join("、") +
      "。请重新预览" : "项目修订已变化，请重新预览批量覆盖", ids.length ? {node_id:ids[0], node_ids:ids} : undefined);
  }
  applyOverridesToCopy(entry, model, proposal) {
    this.checkOverrideDrafts(entry, model, proposal.generation, this.batchSnapshots.get(proposal)?.stamps);
    for (const {node_id, changes} of proposal.override_batch) {
      const binding = model.udm_workspace.bindings[node_id];
      const overrides = binding.parameter_overrides;
      for (const change of changes) {
        if ((overrides[change.name] ?? null) !== change.before)
          throw new Fault("DRAFT_CONFLICT", 409, node_id + " 覆盖值已变化", {node_id});
        if (change.after === null) delete overrides[change.name];
        else overrides[change.name] = change.after;
      }
      if (binding.applied_digest) binding.applied_draft_digest ??= binding.applied_digest;
      binding.applied_digest = hash([proposal.digest, node_id, overrides]);
      if (model.udm_workspace.receipt?.node_id === node_id) delete model.udm_workspace.receipt;
    }
  }
  applyBindings(entry, model, proposal) {
    const generation = this.projects.catalog(entry).generation;
    if (generation !== proposal.generation) throw conflict();
    const rows = proposal.binding_batch;
    const drafts = this.reviewedTargets(entry,model,generation,rows.map(r => ({node_id:r.node_id,expected_draft_revision:r.draft_revision})));
    const workspace = this.batchSnapshots.get(proposal);
    if (!workspace || drafts.some((d,i) => d.review.digest !== rows[i].applied_digest)) throw conflict();
    model.udm_workspace = workspace;
    this.projects.commit(entry,model,[],true);
    this.batchSnapshots.delete(proposal);
    return Object.assign(proposal,{status:"applied",applied_revision:model.revision});
  }
  discard(entry, args) {
    this.shutdown.signal.throwIfAborted();
    this.cancelCheck(entry, args.node_id);
    const { model, draft } = this.resolve(entry, args);
    if (!draft) return;
    const candidate = appliedCandidate(model, args.node_id) ?? udmSeed(model, args.node_id);
    writeJson(this.file(entry, model, args.node_id), {
      ...draft,
      revision: draft.revision + 1,
      base_revision: model.revision,
      author: "human",
      base_generation: this.projects.catalog(entry).generation,
      dependencies: dependencies(model, args.node_id),
      discarded: true,
      agent_candidate: null,
      candidate,
      context: contextKey(model, args.node_id, candidate),
      review: null,
    });
  }
}
