import { projectVersion } from "../shared/document.js";
import { Backups } from "./backup.js";
import { writeJson, writeGroup, recoverWrites } from "./json-file.js";
import { seriesSummary } from "../shared/inlet-series.js";
import { compileTransfers } from "./transfers.js";
import fs from "node:fs";

import path from "node:path";
import { UdmDrafts, appliedCandidate, udmSeed, verifyImportedBindings } from "./udm.js";
import { editTopology } from "./topology.js";
import { compositesOf, planComposite } from "../shared/composites.js";
import { componentBases, compositePresets } from "../shared/composite-presets.js";
import { presetOf, vocabularyPresets, wordsOf } from "../shared/vocabulary.js";
import { graphCapacity } from "./capacity.js";
import { applyFlowLayout, proposalFlowLayout, unchangedLayoutReason } from "../shared/flow-layout.js";
import { templateDocument, templates } from "./templates.js";
import { catalogIndex, resolveCatalog } from "./input-catalog.js";
import { plant } from "./bsm1.js";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}
/** Digest of what a run depends on; layout and canvas annotations do not change it. */
export const computeDigest = (model) => digest(JSON.stringify(computeContent(model)));
/** Carries the compute revision forward unless the computed content differs from the saved project. */
function stampCompute(saved, next) {
  next.compute_revision = computeDigest(saved) === computeDigest(next) ? computeRevision(saved) : next.revision;
}
function equal(a, b) {
  return (
    typeof a === "string" &&
    typeof b === "string" &&
    a.length === 64 &&
    b.length === 64 &&
    /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
import {
  Fault,
  importDocument,
  validateGraph,
  editDocument,
  lookupField,
  supportsVolumeMode,
  ownValue,
  components,
  componentFields,
  componentMeasures,
  componentUnit,
  computeContent,
  computeRevision,
  zonesOf,
} from "../shared/document.js";
export { Fault };
export { writeJson };
// A single downstream connection gives flow and volume an unambiguous referent.
function inletHydraulics(graph, change) {
  if (change.field !== "concentration") return;
  const inlet = graph.nodes.find((node) => node.id === change.object_id);
  if (inlet?.type !== "input" || inlet.forcing) return;
  const outgoing = graph.edges.filter((edge) => edge.source === inlet.id);
  if (outgoing.length !== 1) return;
  const [edge] = outgoing;
  const reactor = graph.nodes.find((node) => node.id === edge.target);
  if (!["tank", "udm"].includes(reactor?.type)) return;
  // Imported canvases can store numbers as strings or leave a cell blank.
  const number = (v) => typeof v === "string" && v.trim() ? Number(v) : v;
  const flow = number(edge.data?.flow_rate);
  const volume = number(reactor.data?.volume);
  if (!Number.isFinite(flow) || !Number.isFinite(volume)) return;
  return { edge_id: edge.id, flow_m3_h: flow, reactor_id: reactor.id, volume_m3: volume };
}

const proposalTtlSeconds = 600;
const applyModes = ["confirm", "auto"];
// Automatic edits the engineer can step back through, per session.
const undoLimit = 20;
// A saved project's content apart from its revision numbers, which an undo moves forward.
const contentHash = (text) => {
  const { revision: _revision, compute_revision: _compute, ...rest } = JSON.parse(text);
  return digest(JSON.stringify(rest));
};
export const projectActions = ["create", "select", "rename", "duplicate", "archive", "restore"];
function projectAction(args) {
  const action = args.action ?? (args.mode === "preview_template" ? "create" : args.mode === "preview_select" ? "select" : undefined);
  if (!projectActions.includes(action)) throw new Fault("INVALID_MODE", 422, "未知的项目操作");
  return action;
}
function projectName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 60 || [...name].some(c => c.codePointAt(0) < 32 || c === "\u007f"))
    throw new Fault("INVALID_NAME", 422, "项目名称须为 1–60 个字符，不含控制字符");
  return name;
}
const denied = () => new Fault("PROJECT_ACCESS_DENIED", 403);
function checkedViewport(value) {
  if (value === undefined) return;
  if (!value || ![value.width, value.height].every(n => Number.isSafeInteger(n) && n > 0))
    throw new Fault("INVALID_INPUT", 422, "画布宽高须为有效的像素尺寸");
  return { width: value.width, height: value.height };
}
/**
 * A composite proposed from chat gets the unit check the workbench editor gives it, against the
 * components as the proposal leaves them. Parameters are checked once a reactor is bound;
 * before that, reading a run resolves them.
 */
function checkCompositeUnits(model, topology) {
  const ops = topology.filter((op) => op.kind === "set_composite");
  if (!ops.length) return;
  const declared = new Map();
  if (model.model_family === "udm")
    for (const n of model.editor.nodes.filter((n) => n.type === "udm")) {
      let candidate = null;
      try {
        candidate = appliedCandidate(model, n.id);
      } catch {
        // An unbound or damaged binding declares nothing here; compute preflight reports it.
      }
      for (const p of candidate?.parameters ?? []) if (!declared.has(p.name)) declared.set(p.name, p.unit ? { unit: p.unit } : {});
    }
  const parameter = (name) => (declared.size ? (declared.get(name) ?? null) : {});
  const bases = componentBases(model.editor);
  for (const op of ops) {
    const { errors } = planComposite(op, { ...bases, parameter });
    if (errors.length) throw new Fault("INVALID_COMPOSITE", 422, op.label + "：" + errors.join("；"), { object_type: "composite", object_id: op.id });
  }
}

export class Projects {
  constructor(root) {
    this.root = fs.realpathSync(root);
    this.udm = new UdmDrafts(this);
    this.backups = new Backups(this);
    this.authorities = new Map();
    this.authorizationRevisions = new Map();
    this.proposalScopes = new WeakMap();
    this.closed = false;
    this.proposals = new Map();
    this.latest = new Map();
    this.templateSnapshots = new WeakMap();
    this.hydraulicEdits = new WeakMap();
    this.displays = new Map();
    // Full automation is granted for one active model in one session, for this host lifetime.
    this.fullAutoProjects = new Map();
    // Per session: model edits saved in 自动应用 mode, newest last, with the file before and after.
    this.undoStacks = new Map();
  }
  recoverWrites() {
    recoverWrites(this.root);
  }
  get registry() {
    return path.join(this.root, "bindings.json");
  }
  entries() {
    if (fs.existsSync(path.join(this.root,".aw-pending.json")))
      throw new Fault("SAVE_RECOVERY_REQUIRED",409,"上次项目保存未完成，请检查工作区并重新启动宿主");
    return JSON.parse(fs.readFileSync(this.registry, "utf8"));
  }
  createWorkspace(sessionId, capabilityHash, parent, templateId = "mixed_tank") {
    if (!sessionId || !/^[0-9a-f]{64}$/.test(capabilityHash)) throw denied();
    if (!["mixed_tank", "udm_blank"].includes(templateId)) throw new Fault("UNKNOWN_TEMPLATE");
    const entries = this.entries(),
      previous = entries.find((item) => item.sessionId === sessionId);
    if (previous) {
      if (!equal(previous.capabilityHash, capabilityHash)) throw denied();
      return previous;
    }
    let base = this.root;
    if (parent !== undefined) {
      if (typeof parent !== "string" || !path.isAbsolute(parent))
        throw new Fault("INVALID_LOCATION", 422, "请选择现有文件夹");
      try {
        base = fs.realpathSync(parent);
        if (!fs.statSync(base).isDirectory()) throw Error();
      } catch {
        throw new Fault("INVALID_LOCATION", 422, "所选文件夹不可用，请重新选择");
      }
    }
    const id = "w_" + randomUUID(), dir = path.join(base, id);
    const editor = templateDocument(templateId);
    const entry = {
      projectId: id,
      ...(base !== this.root ? { parentDirectory: base } : {}),
      name: templateId === "mixed_tank" ? "混合槽示例" : editor.name,
      sessionId,
      capabilityHash,
    };
    editor.name = entry.name;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch {
      throw new Fault("LOCATION_UNWRITABLE", 422, "无法在所选位置创建工作区，请选择可写文件夹");
    }
    try {
      const initial = {
        schema_version: "aw_project.v1",
        project_id: id,
        revision: 1,
        model_family: templateId === "udm_blank" ? "udm" : "material_balance",
        editor,
      };
      writeGroup(this.root, [[path.join(dir, "model.json"), initial],
        ...recoveryFiles(this, entry), [this.registry, [...entries, entry]]]);
    } catch (e) {
      if (!fs.existsSync(path.join(this.root, ".aw-pending.json"))) fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return entry;
  }
  bind(sessionId, projectId, ticket, capabilityHash) {
    const entries = this.entries();
    const entry = entries.find((p) => p.projectId === projectId);
    if (
      entry?.sessionId &&
      sessionId === entry.sessionId &&
      /^[0-9a-f]{64}$/.test(capabilityHash)
    ) {
      const file = path.join(this.area(entry), ".aw-recovery.json");
      if (!fs.existsSync(file) || fs.realpathSync(file) !== file)
        throw denied();
      const recovery = JSON.parse(fs.readFileSync(file));
      if (
        recovery.owner !== sessionId ||
        recovery.expires <= Date.now() ||
        !equal(entry.capabilityHash, recovery.previous) ||
        !equal(recovery.ticketHash, digest(ticket)) ||
        equal(entry.capabilityHash, capabilityHash)
      )
        throw denied();
      const renewed = {...entry, capabilityHash};
      const registry = [this.registry, entries.map(p => p === entry ? renewed : p)];
      if (renewed.projectId.startsWith("w_")) writeGroup(this.root, [...recoveryFiles(this, renewed), registry]);
      else writeJson(...registry);
      this.revoke(entry);
      return;
    }
    if (
      !sessionId ||
      !entry ||
      entry.sessionId ||
      entries.some((p) => p.sessionId === sessionId) ||
      !equal(entry.ticketHash, digest(ticket)) ||
      !/^[0-9a-f]{64}$/.test(capabilityHash)
    )
      throw denied();
    const bound = {...entry, sessionId, capabilityHash};
    delete bound.ticketHash;
    writeJson(this.registry, entries.map(p => p === entry ? bound : p));
  }
  // Each capability or authorization change invalidates pending work, including off→on.
  scope(entry) {
    if (this.closed) throw new Fault("HOST_STOPPING", 503);
    const active = this.session(entry.sessionId, entry.projectId);
    if (active.capabilityHash !== entry.capabilityHash || active.applyMode !== entry.applyMode) throw denied();
    let scope = this.authorities.get(entry.sessionId);
    if (!scope) {
      const controller = new AbortController();
      scope = {id:randomUUID(), controller, signal:controller.signal};
      this.authorities.set(entry.sessionId, scope);
    }
    return scope;
  }
  assertScope(entry, scope) {
    if (!scope || scope.signal.aborted || scope !== this.scope(entry))
      throw new Fault("AUTHORIZATION_CHANGED", 409, "会话授权或当前项目已改变，请重新核对");
  }
  authorizationRevision(entry) {
    return this.authorizationRevisions.get(entry.sessionId) ?? 0;
  }
  revoke(entry) {
    this.revokeBatch?.(entry);
    const owner = entry.sessionId;
    this.authorizationRevisions.set(owner,this.authorizationRevision(entry)+1);
    this.fullAutoProjects.delete(owner);
    this.authorities.get(owner)?.controller.abort(new Fault("AUTHORIZATION_CHANGED",409,"项目或授权已改变"));
    this.authorities.delete(owner);
    this.invalidate(entry);
  }
  close() {
    this.closed = true;
    for (const scope of this.authorities.values()) scope.controller.abort(new Fault("HOST_STOPPING",503));
    this.authorities.clear();
    return Promise.all([this.udm.close(),this.backups.idle()]);
  }
  /** The project grant temporarily takes precedence over the session's saved edit preference. */
  applyMode(entry, active) {
    const granted = this.fullAutoProjects.get(entry.sessionId);
    if (granted && granted === (active ?? this.catalog(entry).active)) return "full_auto";
    return entry.applyMode === "auto" ? "auto" : "confirm";
  }
  enableFullAuto(entry, modelId) {
    if (modelId !== this.catalog(entry).active)
      throw new Fault("PROJECT_CHANGED", 409, "请在当前项目重新选择全自动");
    if (this.fullAutoProjects.get(entry.sessionId) === modelId) return;
    this.revoke(entry);
    this.fullAutoProjects.set(entry.sessionId, modelId);
  }
  /** Only the workbench sets the mode; no model tool can. */
  setApplyMode(entry, mode) {
    if (!applyModes.includes(mode)) throw new Fault("INVALID_INPUT", 422, "mode");
    const entries = this.entries();
    const row = entries.find((p) => p.sessionId === entry.sessionId && p.projectId === entry.projectId);
    if (!row || row.capabilityHash !== entry.capabilityHash) throw denied();
    if (this.applyMode(row) === mode) return;
    if (mode === "confirm") delete row.applyMode;
    else row.applyMode = mode;
    writeJson(this.registry, entries);
    if (mode === "confirm") delete entry.applyMode;
    else entry.applyMode = row.applyMode;
    this.revoke(entry);
  }
  /**
   * Applies an agent preview at once for a session in 自动应用 mode. Model edits keep the
   * project file from before so the engineer can step back through them.
   */
  autoApply(entry, p) {
    this.assertScope(entry, this.proposalScopes.get(p));
    if (p.status === "applied") return p;
    const mode = this.applyMode(entry);
    if (mode === "confirm" || ["archive","restore","restore_file"].includes(p.project_action) ||
        (mode === "full_auto" && p.project_action && !(p.project_action === "rename" && p.target_id === p.project_id)))
      throw new Fault("APPROVAL_REQUIRED",403);
    const undoable = !p.project_action && !p.binding_batch;
    const file = this.file(entry, p.project_id);
    const before = undoable ? fs.readFileSync(file, "utf8") : null;
    p.auto = true;
    const applied = this.decide(entry, p.proposal_id, "approve", p.digest);
    if (undoable) this.rememberEdit(entry,p,file,before);
    return applied;
  }
  rememberEdit(entry,p,file,before) {
      const stack = this.undoStacks.get(entry.sessionId) ?? [];
      stack.push({ proposal_id: p.proposal_id, project_id: p.project_id, before, after: contentHash(fs.readFileSync(file, "utf8")) });
      if (stack.length > undoLimit) stack.shift();
      this.undoStacks.set(entry.sessionId, stack);
  }
  /** The newest automatic edit, while the project still matches what it saved. */
  undoable(entry) {
    const top = this.undoStacks.get(entry.sessionId)?.at(-1);
    if (!top || this.catalog(entry).active !== top.project_id) return null;
    return contentHash(fs.readFileSync(this.file(entry, top.project_id), "utf8")) === top.after ? top : null;
  }
  /** Restores the project as it was before the newest automatic edit, as a new revision. */
  undo(entry, proposalId) {
    const top = this.undoable(entry);
    if (!top) throw new Fault("UNDO_UNAVAILABLE", 409, "项目在自动修改之后又有变化，不能撤销");
    if (proposalId !== undefined && top.proposal_id !== proposalId)
      throw new Fault("UNDO_UNAVAILABLE", 409, "之后还有一次自动修改，请先撤销最近的一次");
    const file = this.file(entry, top.project_id);
    const current = JSON.parse(fs.readFileSync(file, "utf8"));
    const restored = JSON.parse(top.before);
    restored.revision = current.revision + 1;
    stampCompute(current, restored);
    writeJson(file, restored);
    this.invalidate(entry);
    this.undoStacks.get(entry.sessionId).pop();
    const p = this.proposals.get(top.proposal_id);
    if (p) {
      p.status = "undone";
      p.undone_revision = restored.revision;
      this.latest.set(entry.sessionId, p.proposal_id);
    }
    return restored;
  }
  session(sessionId, projectId) {
    const entry = this.entries().find(
      (p) => p.sessionId && p.sessionId === sessionId,
    );
    if (!entry || (projectId !== undefined && entry.projectId !== projectId))
      throw new Fault("PROJECT_ACCESS_DENIED", 403, "本会话没有绑定该工作台项目。项目只对绑定它的主会话开放，子 Agent 不能读写或运行，请交回主会话处理");
    return entry;
  }
  authorize(sessionId, projectId, capability) {
    const entry = this.session(sessionId, projectId);
    if (!equal(entry.capabilityHash, digest(capability))) throw denied();
    return entry;
  }
  area(entry) {
    if (
      !/^(?:A|B|w_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(
        entry.projectId,
      )
    )
      throw denied();
    const parent = entry.parentDirectory ?? this.root;
    if (typeof parent !== "string" || !path.isAbsolute(parent)) throw denied();
    const dir = path.join(parent, entry.projectId);
    try {
      if (fs.realpathSync(dir) !== dir || !fs.statSync(dir).isDirectory()) throw denied();
    } catch (err) {
      if (!entry.parentDirectory) throw err;
      throw new Fault("WORKSPACE_UNAVAILABLE", 409, "工作区不可用，请重新连接或恢复原文件夹：" + dir);
    }
    return dir;
  }
  catalog(entry) {
    const file = path.join(this.area(entry), "catalog.json");
    if (!fs.existsSync(file))
      return {
        generation: 0,
        active: entry.projectId,
        items: [{ id: entry.projectId, name: entry.name || entry.projectId }],
      };
    if (fs.realpathSync(file) !== file) throw denied();
    return JSON.parse(fs.readFileSync(file));
  }
  file(entry, id) {
    const dir = this.area(entry);
    const f =
      id === entry.projectId
        ? path.join(dir, "model.json")
        : /^p_[0-9a-f-]{36}$/.test(id)
          ? path.join(dir, id, "model.json")
          : null;
    if (!f || fs.realpathSync(f) !== f) throw denied();
    return f;
  }
  read(entry, id = this.catalog(entry).active) {
    const model = JSON.parse(fs.readFileSync(this.file(entry, id)));
    if (model.project_id !== id || model.schema_version !== projectVersion(model.editor))
      throw new Fault("INVALID_DOCUMENT");
    // P0 projects already contain the benchmark graph. Resolve their capability without changing the saved revision.
    if (model.editor.metadata?.template_source === "bsm1_open_flow") {
      model.model_family = "bsm1_open_steady";
      model.editor.metadata.calculationParameters ??= { ...plant.parameters };
    }
    return model;
  }
  current(entry, id, rev) {
    if (this.catalog(entry).active !== id)
      throw new Fault("PROJECT_CHANGED", 409, "model_id 需要活动项目的 ID。请从 aw_read_model(view=overview) 读取 project_id 和 revision，UDM 定义 ID 仅用于反应模型");
    const model = this.read(entry, id);
    if (model.revision !== rev)
      throw new Fault(
        "REVISION_CONFLICT",
        409,
        "当前修订 " + model.revision + "，请求修订 " + rev,
      );
    return model;
  }
  switch(entry, catalog, id, writes = []) {
    this.assertBatchIdle?.(entry);
    if (!catalog.items.some((p) => p.id === id)) throw denied();
    if (catalog.active === id) return;
    catalog.active = id;
    this.saveCatalog(entry, catalog, writes);
    this.revoke(entry);
  }
  import(entry, request) {
    this.current(entry, request.model_id, request.expected_revision);
    const catalog = this.catalog(entry),
      id = "p_" + randomUUID();
    const model = importDocument(
      request.document,
      id,
      new Date().toISOString(),
    );
    compileTransfers(model.editor);
    verifyImportedBindings(model);
    const dir = path.join(this.area(entry), id);
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      catalog.items.push({ id, name: model.editor.name });
      this.switch(entry, catalog, id, [[path.join(dir, "model.json"), model]]);
      return model;
    } catch (e) {
      // Keep a partially restored directory available for another recovery attempt.
      if (!fs.existsSync(path.join(this.root, ".aw-pending.json"))) fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }
  select(entry, req) {
    this.current(entry, req.model_id, req.expected_revision);
    this.switch(entry, this.catalog(entry), req.target_id);
  }
  recordDisplay(entry, shown, catalog, model) {
    if (!shown || !["sidebar", "main"].includes(shown.surface) ||
        !["model", "udm", "result", "compare", "engineering"].includes(shown.view) ||
        !Number.isSafeInteger(shown.revision) || shown.revision < 1 ||
        !Number.isSafeInteger(shown.generation) || shown.generation < 0 ||
        typeof shown.project_id !== "string")
      throw new Fault("INVALID_INPUT", 422, "工作台显示状态无效");
    const viewport = checkedViewport(shown.viewport);
    if (catalog.active !== shown.project_id || catalog.generation !== shown.generation || shown.revision > model.revision) return;
    const latest = this.displays.get(entry.sessionId) ?? {};
    const last = latest[shown.surface];
    if (last?.generation === shown.generation && last.revision > shown.revision) return;
    latest[shown.surface] = { project_id: shown.project_id, revision: shown.revision,
      generation: shown.generation, view: shown.view, ...(viewport && shown.view === "model" ? { viewport } : {}), observed_at: Date.now() };
    this.displays.set(entry.sessionId, latest);
  }
  layoutViewport(entry, model, requested) {
    if (requested !== undefined) return checkedViewport(requested);
    if (!this.displays.has(entry.sessionId)) return;
    const generation = this.catalog(entry).generation;
    const displays = Object.values(this.displays.get(entry.sessionId));
    return displays.filter(d => d.project_id === model.project_id && d.generation === generation && d.viewport)
      .sort((a, b) => b.observed_at - a.observed_at)[0]?.viewport;
  }
  overview(entry, model) {
    const catalog = this.catalog(entry);
    return { bound: true, project_id: model.project_id, name: model.editor.name, revision: model.revision,
      compute_revision: computeRevision(model), apply_mode: this.applyMode(entry), model_family: model.model_family, authoring_mode: model.editor.metadata?.authoring_mode ?? "default",
      generation: catalog.generation, projects: catalog.items, templates,
      capability: model.model_family === "bsm1_open_steady" ? "open_loop_steady" : "requires_preflight",
      capacity: graphCapacity(model),
      counts: { nodes: model.editor.nodes.length, hydraulic: model.editor.edges.filter(e => e.data?.kind !== "transfer").length,
        transfers: model.editor.edges.filter(e => e.data?.kind === "transfer").length,
        zones: zonesOf(model.editor).length,
        composites: compositesOf(model.editor).length,
        applied_reactors: model.editor.nodes.filter(n => n.type === "udm" && model.udm_workspace?.bindings?.[n.id]).length },
      last_displayed: this.displays.get(entry.sessionId) ?? {} };
  }
  commit(entry, model, ops, changed = false) {
    for (const op of ops) changed = editDocument(model, op) || changed;
    if (changed) {
      validateGraph(model.editor);
      compileTransfers(model.editor);
      const saved = this.read(entry, model.project_id);
      model.revision++;
      stampCompute(saved, model);
      writeJson(this.file(entry, model.project_id), model);
      this.invalidate(entry);
    }
    return model;
  }
  update(entry, req) {
    const model = this.current(entry, req.model_id, req.expected_revision);
    const op = req.operation;
    const viewport = checkedViewport(req.viewport);
    const changed = editDocument(model, op);
    if (changed && (op.kind === "connect" || op.kind === "reconnect")) {
      const kind = op.kind === "connect" ? "add_edge" : "reconnect_edge";
      applyFlowLayout(model.editor, proposalFlowLayout(model.editor, [{ kind, id: op.id }], [],
        viewport ?? this.layoutViewport(entry, model), model.udm_workspace?.bindings));
    }
    return this.commit(entry, model, [], changed);
  }
  summary(model, objectId, requestedHour) {
    if (requestedHour!==undefined && !model.editor.nodes.some(n=>n.id===objectId && n.forcing))
      throw new Fault("INVALID_FORCING",422,"查原表时刻需要指定已导入进水表的节点");
    const g = model.editor,
      keys = components(g);
    const zoneOf = new Map(zonesOf(g).flatMap((z) => z.node_ids.map((id) => [id, z.id])));
    const compact = (list, object_type) =>
      list
        .filter((n) => !objectId || n.id === objectId)
        .slice(0, 100)
        .map((n) => {
          const data = n.data || {};
          if (object_type === "edge" && data.kind === "transfer") {
            const definition = ownValue(g.metadata?.transfer_groups,data.group);
            const units = Object.fromEntries(Object.keys(definition?.flux_g_h ?? {}).map(k=>[k,componentMeasures(g,k).flux]));
            return {id:n.id, source:n.source, target:n.target, kind:"transfer", units, ...(new Set(Object.values(units)).size === 1 && {unit:Object.values(units)[0]}),
              group:data.group, parameters:data.parameters, definition};
          }
          if (object_type === "edge")
            return {
              id: n.id,
              source: n.source,
              target: n.target,
              flow_rate: data.flow_rule === "balance" || (data.flow_rule === "inlet" && g.nodes.some(node=>node.id===n.source && node.forcing)) ? null : data.flow_rate ?? null,
              ...(data.flow_rule ? {flow_rule:data.flow_rule} : {}),
              unit: "m³/h",
              concentration_transform: data.concentration_transform ?? {},
            };
          return {
            id: n.id,
            label: data.label ?? null,
            type: n.type,
            position: n.position,
            zone: zoneOf.get(n.id) ?? null,
            ...(supportsVolumeMode(n.type) ? {volume_mode: n.volume_mode ?? "fixed"} : {}),
            ...(n.forcing ? {forcing:seriesSummary(n.forcing,requestedHour)} : {}),
            volume: data.volume ?? null,
            volume_unit: "m³",
            concentrations: Object.fromEntries(
              keys.map((k) => [
                k,
                { value: ownValue(data, k) ?? null, unit: componentUnit(g, k) },
              ]),
            ),
          };
        });
    const result = {
      project_id: model.project_id,
      revision: model.revision,
      name: g.name,
      components: componentFields(g),
      ...(g.metadata?.quantity_kinds && {quantity_kinds:g.metadata.quantity_kinds}),
      nodes: compact(g.nodes, "node"),
      edges: compact(g.edges, "edge"),
      // Named groups of nodes, so the engineer can refer to 好氧区 or 泥水分离 instead of node IDs.
      zones: zonesOf(g).filter((z) => !objectId || z.id === objectId || z.node_ids.includes(objectId)),
      // Sums such as 总氮 that runs are read in; presets are ready-made definitions for set_composite.
      ...(!objectId && { composites: compositesOf(g), composite_presets: compositePresets(g).filter((c) => !compositesOf(g).some((x) => x.id === c.id)),
        // The interface's words for this project's flow roles; set_vocabulary changes them.
        vocabulary: { preset: presetOf(g).id, words: wordsOf(g), presets: vocabularyPresets.map((p) => ({ id: p.id, label: p.label })) } }),
    };
    const inlet = g.nodes.find((n) => n.id === "n_in");
    if (
      inlet &&
      (!objectId || objectId === inlet.id) &&
      Object.hasOwn(inlet.data, "COD")
    )
      Object.assign(result, {
        node_id: inlet.id,
        component: "COD",
        value: inlet.data.COD,
        unit: componentUnit(g, "COD"),
      });
    if (objectId && !result.nodes.length && !result.edges.length)
      throw new Fault("OBJECT_NOT_FOUND", 404);
    return result;
  }
  invalidate(entry) {
    const p = this.proposals.get(this.latest.get(entry.sessionId));
    if (p?.status === "pending") p.status = "stale";
  }
  expire(p) {
    if (p?.status === "pending" && Date.now() >= p.expires_at)
      p.status = "expired";
    return p;
  }
  state(entry, displayed) {
    const catalog = this.catalog(entry),
      model = this.read(entry, catalog.active);
    if (displayed !== undefined) this.recordDisplay(entry, displayed, catalog, model);
    const p = this.expire(this.proposals.get(this.latest.get(entry.sessionId)));
    const drafts = model.model_family === "udm" ? this.udm.reader(entry, model, catalog.generation) : null;
    const editors = model.model_family === "udm" ? model.editor.nodes.filter((n) => n.type === "udm").map((node) => {
      try {
        const applied = appliedCandidate(model, node.id);
        return {
          node_id: node.id, node_label: node.data.label || node.id, initial: node.data,
          keys: components(model.editor), candidate: applied ?? udmSeed(model, node.id),
          applied, draft: drafts(node.id),
        };
      } catch (error) {
        return { node_id: node.id, error: error.message };
      }
    }) : [];
    return {
      catalog, model, input_catalog: catalogIndex, workspace_directory: this.area(entry),
      compute_engines: this.engines, capacity: graphCapacity(model),
      udm_editors: editors,
      udm_editor: editors[0], udm_draft: editors[0]?.draft ?? null,
      review: p?.project_id === model.project_id && !(p.project_action && p.status === "applied")
        ? { ...p, ...((p.auto || p.combined_edit) && { undoable: this.undoable(entry)?.proposal_id === p.proposal_id ||
          (p.status === "undone" && !!this.undoable(entry)) }) } : null,
      apply_mode: this.applyMode(entry, catalog.active),
      authorization_revision: this.authorizationRevision(entry),
    };
  }
  previewProject(entry, args, source = "workbench") {
    const action = projectAction(args);
    const name = args.name === undefined ? undefined : projectName(args.name);
    if (source === "workbench" && args.retry_proposal_id !== undefined) {
      const old = this.proposal(entry, args.retry_proposal_id);
      if (this.latest.get(entry.sessionId) !== old.proposal_id || !old.project_action ||
          !["stale", "expired"].includes(old.status) || old.project_action !== action ||
          old.template_id !== args.template_id || old.target_id !== args.target_id || (old.requested_name ?? undefined) !== name)
        throw new Fault("INVALID_TARGET", 409, "请重新选择要预览的项目。");
      source = old.source;
    }
    const model = this.current(entry, args.project_id, args.expected_revision);
    const catalog = this.catalog(entry);
    if (catalog.generation !== args.expected_generation)
      throw new Fault("PROJECT_CHANGED", 409, "请重新读取项目列表，核对当前项目及 generation");
    const create = action === "create";
    if (source === "chat" && create && model.editor.metadata?.authoring_mode === "blank")
      throw new Fault("EDIT_CURRENT_PROJECT", 422, "当前项目选择了从空白搭建，请用 mode=preview 在本图编辑。新建其他模板可从右栏的新建菜单选择。");
    const { template_id } = args;
    if (create ? args.target_id !== undefined : template_id !== undefined) throw new Fault("INVALID_INPUT", 422);
    if (name !== undefined && !["rename", "duplicate"].includes(action)) throw new Fault("INVALID_INPUT", 422, "只有重命名和复制可以指定名称");
    const archived = catalog.archived ?? [];
    const target_id = create ? undefined : args.target_id ?? (["rename", "duplicate"].includes(action) ? catalog.active : undefined);
    const listed = catalog.items.find(p => p.id === target_id);
    if (action === "select" && (!listed || catalog.active === target_id))
      throw new Fault("INVALID_TARGET", 422, "请选择项目列表中的其他项目");
    if (["rename", "duplicate"].includes(action) && !listed) throw new Fault("INVALID_TARGET", 422, "请选择项目列表中的项目");
    if (action === "archive" && (!listed || catalog.active === target_id))
      throw new Fault("INVALID_TARGET", 422, catalog.active === target_id ? "不能归档当前项目，请先切换到其他项目" : "请选择项目列表中的项目");
    if (action === "restore" && !archived.some(p => p.id === target_id)) throw new Fault("INVALID_TARGET", 422, "请选择已归档的项目");
    if (action === "rename" && name === undefined) throw new Fault("INVALID_NAME", 422, "请给出新名称");
    if (action === "rename" && name === listed.name) throw new Fault("NO_CHANGES", 422, "名称没有变化");
    const previous = this.expire(this.proposals.get(this.latest.get(entry.sessionId)));
    if (previous?.status === "pending" && previous.source === source && previous.project_action === action &&
        previous.template_id === template_id && previous.target_id === target_id && (previous.requested_name ?? undefined) === name &&
        previous.base_revision === model.revision && previous.generation === catalog.generation) return previous;
    const source_document = create ? templateDocument(template_id) : this.read(entry, target_id);
    const previewModel = create ? importDocument(source_document, model.project_id, new Date().toISOString()) : source_document;
    if (create) verifyImportedBindings(previewModel);
    const graph = previewModel.editor;
    validateGraph(graph);
    compileTransfers(graph);
    const current_name = create ? undefined : (listed ?? archived.find(p => p.id === target_id)).name;
    const result_name = action === "rename" ? name : action === "duplicate" ? name ?? current_name + " 副本" : graph.name;
    const clarifier = create && (template_id === "clarifier_1d" || template_id === "clarifier_3x3");
    const preview = {
      capacity:graphCapacity(previewModel),
      name: result_name,
      nodes: graph.nodes.map(n => ({
        id: n.id, type: n.type, label: n.data.label || n.id, volume: n.data.volume ?? null,
        ...(clarifier && {position: n.position}),
      })),
      edges: graph.edges.map(e => ({ id: e.id, source: e.source, target: e.target, kind: e.data?.kind ?? "hydraulic" })),
      bsm1_open_steady: graph.metadata?.template_source === "bsm1_open_flow",
      ...(create && template_id === "udm_bsm1_example" && {bsm1_example: true}),
    };
    const p = this.registerProposal(entry, model, { project_action: action, generation: catalog.generation,
      ...(create ? { template_id } : { target_id, target_name: current_name }),
      ...(name !== undefined ? { requested_name: name } : {}),
      preview, changes: [], document_hash: digest(JSON.stringify(source_document)) }, source);
    if (create) this.templateSnapshots.set(p, source_document);
    return p;
  }
  // Rename and copy from the workbench are direct edits, checked like a reviewed proposal.
  applyProject(entry, args) {
    if (!["rename", "duplicate"].includes(args.action))
      throw new Fault("INVALID_MODE", 422, "该项目操作需要先预览确认");
    const p = this.previewProject(entry, args, "workbench");
    return this.decide(entry, p.proposal_id, "approve", p.digest);
  }
  saveCatalog(entry, catalog, writes = []) {
    const next = {...catalog, generation:catalog.generation + 1};
    const pair = [path.join(this.area(entry), "catalog.json"), next];
    if (writes.length) writeGroup(this.root, [...writes, pair]);
    else writeJson(...pair);
    catalog.generation = next.generation;
    this.batchRenamed?.(entry,catalog);
    this.invalidate(entry);
  }
  applyProjectAction(entry, p) {
    const catalog = this.catalog(entry);
    if (catalog.generation !== p.generation) throw new Fault("PROJECT_CHANGED", 409);
    const req = { model_id: p.project_id, expected_revision: p.base_revision };
    if (p.project_action === "restore_file") return this.backups.install(entry,catalog,p);
    if (p.project_action === "create") {
      const document = this.templateSnapshots.get(p);
      if (!document || digest(JSON.stringify(document)) !== p.document_hash) throw new Fault("TEMPLATE_CHANGED", 409);
      const created = this.import(entry, { ...req, document });
      this.templateSnapshots.delete(p);
      return created;
    }
    const target = this.read(entry, p.target_id);
    if (digest(JSON.stringify(target)) !== p.document_hash) throw new Fault("PROJECT_CHANGED", 409);
    if (p.project_action === "select") {
      this.select(entry, { ...req, target_id: p.target_id });
      return target;
    }
    if (p.project_action === "duplicate") {
      const copy = structuredClone(target);
      copy.editor.name = p.preview.name;
      // Only a local copy may drop bindings left behind by deleted nodes.
      const ids = new Set(copy.editor.nodes.map(node => node.id));
      for (const id of Object.keys(copy.udm_workspace?.bindings ?? {}))
        if (!ids.has(id)) delete copy.udm_workspace.bindings[id];
      return this.import(entry, { ...req, document: copy });
    }
    const archived = catalog.archived ?? [];
    const writes = [];
    if (p.project_action === "rename") {
      // A name is catalog metadata: generation records it, the model revision stays.
      target.editor.name = p.preview.name;
      catalog.items.find(item => item.id === p.target_id).name = p.preview.name;
      writes.push([this.file(entry, p.target_id), target]);
    } else if (p.project_action === "archive") {
      const item = catalog.items.find(i => i.id === p.target_id);
      catalog.items = catalog.items.filter(i => i !== item);
      catalog.archived = [...archived, { ...item, archived_at: new Date().toISOString() }];
    } else if (p.project_action === "restore") {
      const item = archived.find(i => i.id === p.target_id);
      catalog.archived = archived.filter(i => i !== item);
      catalog.items.push({ id: item.id, name: item.name });
    } else throw new Fault("INVALID_MODE");
    const active = target.project_id === catalog.active ? target : this.read(entry, catalog.active);
    this.saveCatalog(entry, catalog, writes);
    return active;
  }
  preview(entry, args, source = "workbench") {
    const {model,details,reviewed,topology}=this.prepareEdits(entry,args);
    const p=this.registerProposal(entry, model, details, source);
    if (reviewed.size) this.hydraulicEdits.set(p,structuredClone(topology));
    return p;
  }
  prepareEdits(entry,args,combined=false) {
    const model = this.current(entry, args.project_id, args.expected_revision);
    if (args.expected_generation !== undefined && this.catalog(entry).generation !== args.expected_generation)
      throw new Fault("PROJECT_CHANGED", 409, "请重新读取当前项目及 generation");
    const { topology: requested = [], changes = [] } = args;
    if (
      !Array.isArray(changes) ||
      !Array.isArray(requested) ||
      changes.length + requested.length < 1 ||
      changes.length + requested.length > 32
    )
      throw new Fault("INVALID_CHANGES", 422, "每次提案须包含 1–32 项修改");
    const { edits: topology, sources } = resolveCatalog(requested, model.project_id);
    if (topology.length + changes.length > 32) throw new Fault("INVALID_CHANGES", 422, "拆分为每批最多 32 个目标");
    const before = digest(JSON.stringify(model));
    const reviewed = new Map();
    const notes = editTopology(model, topology,(op,detail)=>reviewed.set(op,detail));
    checkCompositeUnits(model, topology);
    if (topology.length) compileTransfers(model.editor);
    const ops = [],
      seen = new Set();
    for (const item of changes) {
      const {
        object_type,
        object_id,
        field,
        component,
        unit,
        old_value,
        value,
      } = item;
      if (!["concentration", "volume", "flow_rate", "a", "b"].includes(field))
        throw new Fault("UNKNOWN_FIELD");
      const ref = lookupField(model.editor, item);
      if (!ref.unit || unit !== ref.unit)
        throw new Fault("UNIT_MISMATCH", 422, ref.unit || "请先明确组分单位");
      const old = ref.value;
      if (
        !Object.hasOwn(item, "old_value") ||
        !(
          old_value === old ||
          (typeof old === "string" &&
            old.trim() !== "" &&
            Number.isFinite(Number(old)) &&
            Number(old) === old_value)
        )
      )
        throw new Fault("OLD_VALUE_CONFLICT", 409);
      const key = JSON.stringify([
        object_type,
        object_id,
        field,
        component ?? null,
      ]);
      if (seen.has(key)) throw new Fault("DUPLICATE_FIELD");
      seen.add(key);
      const op = {
        kind: "field",
        object_type,
        object_id,
        field,
        ...(component ? { component } : {}),
        unit,
        old_value: old,
        value,
      };
      editDocument(model, op);
      ops.push(op);
    }
    validateGraph(model.editor);
    const layout = proposalFlowLayout(model.editor, topology, ops, this.layoutViewport(entry, model, args.viewport), model.udm_workspace?.bindings);
    if (!combined && topology.length && digest(JSON.stringify(model)) === before &&
        !(layout && topology.some(op => op.kind === "arrange_layout")))
      throw new Fault("NO_CHANGES", 422, topology.every(op => op.kind === "arrange_layout") ?
        unchangedLayoutReason(model.editor, model.udm_workspace?.bindings) : "拓扑和参数没有变化");
    const details = {
      ...(topology.length && {capacity:graphCapacity(model)}),
      ...(layout ? { layout } : {}),
      ...(sources.length ? { catalog_sources: sources } : {}),
      changes: ops,
      ...(topology.length
        ? {
            topology: topology.map(op => op.kind === "import_forcing" ? {kind:op.kind,id:op.id,...reviewed.get(op)} : {...structuredClone(op),...reviewed.get(op)}),
            topology_review: notes,
            base_hash: before,
          }
        : {}),
    };
    if (!topology.length && ops.length === 1) {
      const hydraulics = inletHydraulics(model.editor, ops[0]);
      if (hydraulics) details.inlet_hydraulics = hydraulics;
    }
    if (combined) details.base_hash=before;
    return {model,details,reviewed,topology};
  }
  registerProposal(entry, model, details, source = "workbench") {
    const previous = this.proposals.get(this.latest.get(entry.sessionId));
    if (previous?.status === "pending") { previous.status = "superseded"; this.hydraulicEdits.delete(previous); }
    const p = {
      proposal_id: randomUUID(), owner: entry.sessionId, project_id: model.project_id,
      project_name: model.editor.name, base_revision: model.revision, ...details, source,
      status: "pending", ttl_seconds: proposalTtlSeconds, expires_at: Date.now() + proposalTtlSeconds * 1000,
    };
    p.digest = digest(JSON.stringify(p));
    this.proposalScopes.set(p, this.scope(entry));
    this.proposals.set(p.proposal_id, p);
    this.latest.set(entry.sessionId, p.proposal_id);
    if (this.proposals.size > 200) {
      for (const [id, record] of this.proposals)
        if (this.latest.get(record.owner) !== id) {
          this.proposals.delete(id);
          break;
        }
    }
    return p;
  }
  proposal(entry, id) {
    const p = this.expire(this.proposals.get(id));
    if (
      !p ||
      p.owner !== entry.sessionId ||
      (p.project_id !== this.catalog(entry).active && !(p.project_action && p.status === "applied"))
    )
      throw denied();
    return p;
  }
  decide(entry, id, decision, hash) {
    const p = this.reviewedProposal(entry, id, hash);
    if (
      (p.status === "applied" && decision === "approve") ||
      (p.status === "rejected" && decision === "reject")
    )
      return p;
    if (p.status === "stale") {
      if (p.override_batch && !p.combined_edit) throw this.udm.staleOverride(entry, p);
      throw new Fault("REVISION_CONFLICT", 409);
    }
    if (p.status !== "pending")
      throw new Fault("PROPOSAL_" + p.status.toUpperCase(), 409);
    if (decision === "reject") {
      this.hydraulicEdits.delete(p);
      p.status = "rejected";
      return p;
    }
    if (decision !== "approve") throw new Fault("INVALID_DECISION");
    this.assertScope(entry, this.proposalScopes.get(p));
    const model = this.current(entry, p.project_id, p.base_revision);
    const manualUndo=p.combined_edit && !p.auto && JSON.stringify(model);
    if (p.combined_edit && digest(JSON.stringify(model))!==p.base_hash) throw new Fault("REVISION_CONFLICT",409);
    if (p.binding_batch) return this.udm.applyBindings(entry,model,p);
    if (p.project_action) {
      const active = this.applyProjectAction(entry, p);
      return Object.assign(p, { status: "applied", active_project_id: active.project_id, applied_revision: active.revision });
    }
    if (p.topology) {
      if (digest(JSON.stringify(model)) !== p.base_hash)
        throw new Fault("REVISION_CONFLICT", 409);
      editTopology(model, this.hydraulicEdits.get(p) ?? p.topology);
    }
    for (const op of p.changes)
      if (lookupField(model.editor, op).value !== op.old_value)
        throw new Fault("OLD_VALUE_CONFLICT", 409);
    if (p.override_batch) this.udm.applyOverridesToCopy(entry,model,p);
    applyFlowLayout(model.editor, p.layout);
    const updated = this.commit(entry, model, p.changes, !!p.topology || !!p.layout || !!p.override_batch);
    if (p.override_batch) this.udm.batchSnapshots.delete(p);
    if (manualUndo) this.rememberEdit(entry,p,this.file(entry,p.project_id),manualUndo);
    this.hydraulicEdits.delete(p);
    p.status = "applied";
    p.applied_revision = updated.revision;
    return p;
  }
  reviewedProposal(entry, id, hash) {
    const p = this.proposal(entry, id);
    if (!equal(p.digest, hash)) throw denied();
    return p;
  }
}

function recoveryFiles(projects, entry) {
  const project = entry.projectId,
    dir = projects.area(entry);
  const code = randomBytes(24).toString("hex");
  const metadata = path.join(dir, ".aw-recovery.json");
  return [[metadata, {
    owner: entry.sessionId,
    previous: entry.capabilityHash,
    expires: Number.MAX_SAFE_INTEGER,
    ticketHash: digest(code),
  }], [path.join(dir, "恢复项目.json"), { [project]: code }]];
}

export function installRecovery(projects, entry) {
  writeGroup(projects.root, recoveryFiles(projects, entry));
}
