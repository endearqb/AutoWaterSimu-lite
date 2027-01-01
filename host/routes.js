import { stateReceipt } from "./batch-status.js";
import { backupOwner } from "./backup.js";
import { udmDraftKiB } from "../shared/solver-settings.js";
import { inspectHydraulics } from "../shared/hydraulics.js";
import { compactReview, reviewDetails, reviewReceipt } from "./run-review.js";
import { catalogEntry, catalogForcing } from "./input-catalog.js";
import { templateDocument } from "./templates.js";
import { requireOwner, requirePeer, requireSessionAccess } from "./admission.js";
import { enterWorkspace } from "./workspace-entry.js";
import { decideFromWorkbench } from "./proposal-decision.js";
import { weatherCharts } from "./engineering.js";
import { logUnexpected } from "./log.js";
import { Fault } from "./projects.js";
import { queryFields } from "./results.js";
import { sankeyKeys } from "./result-sankey.js";
import { parseDocumentText } from "../shared/document.js";
import { API, BUILD } from "../shared/version.js";

function reply(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(payload));
}
async function readBody(req, limit) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Fault("BODY_TOO_LARGE", 413);
    parts.push(chunk);
  }
  try {
    const value = parseDocumentText(Buffer.concat(parts).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error();
    return value;
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault("INVALID_JSON", 400);
  }
}

export function listBoundSessions(ctx, projects, peer) {
  const sessions = [];
  for (const entry of projects.entries()) {
    if (!entry.sessionId) continue;
    try {
      requireSessionAccess(ctx, peer, entry.sessionId, "session/prompt", { request: { sessionId: entry.sessionId } });
      const catalog = projects.catalog(entry);
      sessions.push({ session_id: entry.sessionId, project_name: catalog.items.find(p => p.id === catalog.active)?.name ?? catalog.active,
        projects: catalog.items.length });
    } catch {
      // Sessions the peer may not use, and workspaces whose folder is gone, are left out.
    }
  }
  return sessions;
}

// Workspace entry establishes the capability required by subsequent workbench requests.
export function registerRoutes(ctx, projects, runs, setup) {
  const routes = {
    "workspace-start": { entry: true, keys: ["capability_hash", "pick", "blank"] },
    // The launcher lists bound sessions the signed-in peer may prompt; it reveals names, never capabilities.
    "workspace-list": { peer: true, keys: [] },
    "workspace-bind": { entry: true, keys: ["capability_hash", "project_id", "ticket"] },
    "backup-download": {
      keys: ["model_id","expected_revision","expected_generation"],
      run: (e,d,signal) => projects.backups.export(e,d,signal),
    },
    "backup-preview": {
      upload:true, keys:["model_id","expected_revision","expected_generation","filename"],
      run:(e,d,signal,req)=>projects.backups.preview(e,d,{upload:req,signal}),
    },
    "backup-confirm": {
      upload:true, keys:["proposal_id","digest"],
      run:(e,d,signal,req,caller)=>projects.backups.confirm(e,d,caller,req,signal),
    },
    "setup-status": { keys: [], run: () => setup.status() },
    "setup-start": { keys: [], run: () => setup.start() },
    "clarifier-create": {
      keys: ["model_id","expected_revision","expected_generation"],
      run(e,d) {
        const document = templateDocument("asm1_clarifier");
        projects.import(e,{...d,document});
      },
    },
    "udm-create": {
      keys: ["model_id", "expected_revision", "expected_generation", "convert", "series"],
      run(e, d) {
        if (d.series !== undefined && (d.series !== true || d.convert)) throw new Fault("INVALID_INPUT", 422, "series");
        let editor;
        if (d.convert) {
          const current = projects.current(e, d.model_id, d.expected_revision);
          editor = structuredClone(current.editor);
          if (
            current.model_family !== "material_balance" ||
            editor.nodes.length !== 3 ||
            !["input", "tank", "output"].every(
              (type) =>
                editor.nodes.filter((n) => n.type === type).length === 1,
            )
          )
            throw new Fault("INVALID_UDM", 422, "请选择单池三节点项目转换副本");
          editor.nodes.find((n) => n.type === "tank").type = "udm";
          editor.name += " · UDM 副本";
        } else editor = templateDocument(d.series ? "udm_series" : "udm_single");
        projects.import(e, { ...d, document: editor });
      },
    },
    "udm-save": {
      keys: [
        "model_id",
        "expected_revision",
        "node_id",
        "expected_draft_revision",
        "candidate",
        "rebase",
      ],
      run: (e, d) => projects.udm.save(e, d, "human"),
    },
    "udm-preview": {
      keys: [
        "model_id",
        "expected_revision",
        "node_id",
        "expected_draft_revision",
      ],
      run: (e, d, signal) => projects.udm.preview(e, d, signal),
    },
    "udm-override-preview": {
      keys:["model_id","expected_revision","expected_generation","node_id","zone_id","overrides"],
      run:(e,d,signal) => projects.udm.previewOverrides(e,d,"workbench",signal),
    },
    "udm-bind-preview": {
      keys:["model_id","expected_revision","expected_generation","targets"],
      run:(e,d) => projects.udm.previewBindings(e,d),
    },
    "udm-apply": {
      keys: [
        "model_id",
        "expected_revision",
        "node_id",
        "expected_draft_revision",
        "digest",
      ],
      run: (e, d) => projects.udm.apply(e, d),
    },
    "udm-discard": {
      keys: [
        "model_id",
        "expected_revision",
        "node_id",
        "expected_draft_revision",
      ],
      run: (e, d) => projects.udm.discard(e, d),
    },
    "run-mass": { keys:["run_id","index","component"], run:(entry,args,signal) => runs.query(entry,"run-mass",args,signal) },
    "run-sankey": { keys:sankeyKeys, run:(entry,args,signal) => runs.query(entry,"run-sankey",args,signal) },
    "run-water": { keys:["run_id","index"], run:(entry,args,signal) => runs.query(entry,"run-water",args,signal) },
    "run-weather": { keys:["chart","mode"], run:(_entry, args) => weatherCharts(args) },
    "run-result": {
      keys: queryFields,
      run: (entry, { session_id, project_id, ...args }, signal) =>
        runs.query(entry,"run-result",args,signal),
    },
    "run-check-continuation": {
      keys:["model_id","expected_revision","expected_generation","parent_run_id","parent_index","parent_mode"],
      run:(e,{session_id:_s,project_id:_w,...d},signal)=>runs.checkContinuation(e,d,signal),
    },
    "run-prepare": {
      keys: [
        "model_id",
        "expected_revision",
        "expected_generation",
        "time_limit_sec", "engine", "parent_run_id", "parent_index", "parent_mode", "steady_run_id", "dry_run_id", "weather", "scenario_id","base_scenario_id",
      ],
      run: async (e, d, signal) => reviewReceipt(runs,e,await runs.prepare(e,d,signal),d.base_scenario_id),
    },
    "run-details": {keys:["run_id","job_sha256","section","node_id","offset"],run:(e,d)=>reviewDetails(runs,e,d)},
    "run-reprepare": {keys:["run_id","job_sha256"],run:async(e,d,signal)=>compactReview(await runs.reprepare(e,d.run_id,d.job_sha256,signal))},
    "run-scenario-save": {keys:["run_id","job_sha256","name"],run:(e,d)=>runs.saveScenario(e,d)},
    "run-scenarios": {keys:[],run:e=>({scenarios:runs.scenarios.list(e)})},
    "run-scenario-compare": {keys:["base_scenario_id","scenario_id"],run:(e,d)=>runs.scenarios.compare(e,d.base_scenario_id,d.scenario_id)},
    "run-start": {
      keys: ["run_id", "job_sha256"],
      run: (e, d, signal) => runs.start(e, d.run_id, d.job_sha256, undefined, signal),
    },
    "run-status": { keys: ["run_id"], run: (e, d, signal) => runs.status(e, d.run_id, signal) },
    "run-batches": {
      keys:[],
      run:e=>({batches:runs.batches.list(e,projects.catalog(e).active)}),
    },
    "run-batch": {
      keys:["sim_batch_id"],
      run:(e,d)=>{
        const batch=runs.batches.read(e,projects.catalog(e).active,d.sim_batch_id);
        return {...stateReceipt(batch,true),plan:batch.manifest.plan,rows:batch.progress.rows};
      },
    },
    "run-batch-decision": {
      keys:["sim_batch_id","plan_sha256","decision","expected_generation"],
      run:(e,d)=>runs.batches.decide(e,d,d.decision),
    },
    "run-batch-stop": {
      keys:["sim_batch_id","expected_generation"],
      run:(e,d)=>{
        const batch=runs.batches.read(e,projects.catalog(e).active,d.sim_batch_id);
        return runs.batches.cancel(batch,{target:batch.accepted?"execution":"check"});
      },
    },
    "run-list": {
      keys: ["before","succeeded"],
      run: (e,d) => {
        const {runs:page,total}=runs.historyPage(e,d.before,d.succeeded);
        return {total,...(!d.before && !d.succeeded && {batches:runs.batches.panel(e)}),
        runs: page.map((r) => ({
          ...(r.sim_batch_id && {sim_batch_id:r.sim_batch_id,case_id:r.case_id}),
          run_id: r.run_id,
          created_at: r.created_at,
          status: r.status,
          ...(r.scenario && {scenario:r.scenario}),
          revision: r.source_revision,
          compute_revision: r.compute_revision ?? r.source_revision,
          ...(r.benchmark ? { benchmark: r.benchmark } : {}),
        }))};
      },
    },
    "run-stop": { keys: ["run_id"], run: (e, d) => runs.stop(e, d.run_id) },
    create: {
      keys: ["model_id", "expected_revision", "expected_generation"],
      run: (e, d) => {
        projects.import(e, { ...d, document: templateDocument("mixed_tank") });
      },
    },
    "hydraulic-check": {keys:["model_id","expected_revision","hours","time_h"],run:(e,d)=>inspectHydraulics(projects.current(e,d.model_id,d.expected_revision),{hours:d.hours,time_h:d.time_h})},
    "forcing-file": {keys:["entry_id"],run:(_e,d)=>catalogForcing(catalogEntry(d.entry_id))},
    "catalog-entry": { keys: ["entry_id"], run: (_entry, d) => catalogEntry(d.entry_id) },
    read: { keys: ["displayed"], run: () => {} },
    // The engineer's choice; model tools have no field that reaches it.
    "apply-mode": { keys: ["mode"], run: (e, d) => projects.setApplyMode(e, d.mode) },
    "enable-full-auto": { keys: ["model_id", "expected_generation"], run: (e, d) => projects.enableFullAuto(e, d.model_id) },
    "undo": { keys: ["proposal_id"], run: (e, d) => { projects.undo(e, d.proposal_id); } },
    "edit-preview": {
      keys: ["model_id", "expected_revision", "expected_generation", "topology", "viewport"],
      run: (e, d) => projects.preview(e, { ...d, project_id: d.model_id }),
    },
    "project-preview": {
      keys: ["model_id", "expected_revision", "expected_generation", "action", "template_id", "target_id", "name", "retry_proposal_id"],
      run: (e, d) => projects.previewProject(e, { ...d, project_id: d.model_id,
        action: d.action ?? (d.target_id === undefined ? "create" : "select") }),
    },
    "project-apply": {
      keys: ["model_id", "expected_revision", "expected_generation", "action", "target_id", "name"],
      run: (e, d) => { projects.applyProject(e, { ...d, project_id: d.model_id }); },
    },
    edit: {
      keys: [
        "model_id",
        "expected_revision",
        "expected_generation",
        "operation",
        "viewport",
      ],
      run: (e, d) => projects.update(e, d),
    },
    import: {
      keys: [
        "model_id",
        "expected_revision",
        "expected_generation",
        "document",
      ],
      run: (e, d) => projects.import(e, d),
    },
    select: {
      keys: [
        "model_id",
        "expected_revision",
        "expected_generation",
        "target_id",
      ],
      run: (e, d) => projects.select(e, d),
    },
    decide: {
      keys: ["proposal_id", "decision", "digest"],
      run: (e, d) => decideFromWorkbench(ctx, projects, e, d),
    },
  };
  for (const [operation, route] of Object.entries(routes)) {
    ctx.effect(() =>
      ctx.webServer.register({
        kind: "exact",
        path: API + "/" + operation,
        auth: "required",
        handler: async (req, res, peer) => {
          try {
            const caller = requirePeer(ctx.connection, req, peer);
            if (operation === "setup-start") requireOwner(caller);
            if (operation.startsWith("backup-")) backupOwner(caller);
            if (req.method !== "POST")
              throw new Fault("METHOD_NOT_ALLOWED", 405);
            const type = req.headers["content-type"]?.split(";")[0];
            let d;
            if (route.upload) {
              const header = req.headers["x-aw-backup"];
              if (type !== "application/octet-stream" || typeof header !== "string" || header.length > 8192)
                throw new Fault("INVALID_BACKUP",400,"请使用完整备份文件");
              try { d = parseDocumentText(decodeURIComponent(header)); }
              catch { throw new Fault("INVALID_BACKUP",400); }
              if (!d || typeof d !== "object" || Array.isArray(d)) throw new Fault("INVALID_BACKUP",400);
            } else {
              if (type !== "application/json") throw new Fault("EXPECTED_JSON",415);
              d = await readBody(req,(operation === "import" || operation === "edit-preview")
                ? 4 * 1024 * 1024 : operation === "udm-save" ? udmDraftKiB * 1024 + 16384 :
                ["edit","udm-override-preview"].includes(operation) ? 64 * 1024 : 16384);
            }
            if (route.peer) {
              if (Object.keys(d).length) throw new Fault("UNKNOWN_FIELD", 400);
              reply(res, 200, { build: BUILD, sessions: listBoundSessions(ctx, projects, caller) });
              return;
            }
            if (route.entry) {
              if (Object.keys(d).some(k => k !== "session_id" && !route.keys.includes(k))) throw new Fault("UNKNOWN_FIELD", 400);
              const closed = new AbortController();
              const cancel = () => closed.abort();
              res.once("close", cancel);
              try {
                const signal = AbortSignal.any([closed.signal, runs.shutdown.signal, caller.signal]);
                const value = await enterWorkspace(ctx, projects, signal, caller, operation, d);
                if (!res.destroyed) reply(res, 200, { build: BUILD, ...value });
                return;
              } finally {
                res.off("close", cancel);
              }
            }
            const entry = projects.authorize(
              d.session_id,
              d.project_id,
              String(req.headers["x-aw-capability"] || ""),
            );
            if (
              Object.keys(d).some(
                (k) => !["session_id", "project_id", ...route.keys].includes(k),
              )
            )
              throw new Fault("UNKNOWN_FIELD", 400);
            if (
              route.keys.includes("expected_generation") &&
              d.expected_generation !== projects.catalog(entry).generation
            )
              throw new Fault("PROJECT_CHANGED", 409);
            if (operation === "decide" && projects.proposal(entry,d.proposal_id).project_action === "restore_file")
              backupOwner(caller);
            if (operation === "decide" && d.decision === "approve_and_continue")
              requireSessionAccess(ctx, caller, entry.sessionId, "session/prompt", { request: { sessionId: entry.sessionId } });
            const disconnected = new AbortController();
            const stop = () => disconnected.abort();
            res.once("close", stop);
            let value;
            try {
              const signal = AbortSignal.any([disconnected.signal, runs.shutdown.signal, caller.signal]);
              signal.throwIfAborted();
              value = await route.run(entry, d, signal, req, caller);
              if (signal.aborted || res.destroyed) return;
            } finally {
              res.off("close", stop);
            }
            if (operation === "backup-download") {
              res.writeHead(200,{"Content-Type":"application/zip","Content-Length":value.byteLength,
                "Content-Disposition":'attachment; filename="AutoWaterSimu-lite.zip"',
                "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
              res.end(value);
              return;
            }
            reply(
              res,
              200,
              operation === "catalog-entry" || operation === "forcing-file" || operation === "hydraulic-check" || operation.startsWith("run-") || operation.startsWith("setup-")
                ? { build: BUILD, value }
                : { build: BUILD, ...projects.state(entry, d.displayed),
                  ...(operation === "decide" && value.continuation ? { continuation: value.continuation } : {}) },
            );
          } catch (err) {
            if (res.destroyed || runs.shutdown.signal.aborted) return;
            if (!(err instanceof Fault)) logUnexpected(ctx, operation, err);
            reply(res, err instanceof Fault ? err.status : 500, {
              error: err instanceof Fault ? err.code : "PROJECT_UNAVAILABLE",
              detail: err instanceof Fault ? err.message : undefined,
              ...(err instanceof Fault && err.context ? {context:err.context} : {}),
            });
          }
        },
      }),
    );
  }
}
