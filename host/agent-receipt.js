// Model-facing projections of tool values. Each tool still returns its full canonical
// value (tests, the transcript card and audit read it); `render` only decides what the
// model sees in its context. Everything dropped here is either the model's own input
// echoed back, canvas layout, or provenance the workbench already holds.

const REVIEW_LINES = 40;
const FLOW_ROWS = 24;

const json = (v) => [{ type: "text", text: JSON.stringify(v) }];
const omit = (v, keys) => Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)));

function capLines(v, key, limit) {
  if (!Array.isArray(v[key]) || v[key].length <= limit) return v;
  return { ...v, [key]: v[key].slice(0, limit), [key + "_more"]: v[key].length - limit };
}

// Rows that share one definition and one override set read as a single group.
function bindingGroups(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = JSON.stringify([r.model_id, r.version, r.hash, r.parameter_overrides ?? {}]);
    if (!groups.has(key))
      groups.set(key, { name: r.name, model_id: r.model_id, version: r.version, hash: r.hash,
        ...(Object.keys(r.parameter_overrides ?? {}).length && { parameter_overrides: r.parameter_overrides }),
        node_ids: [] });
    groups.get(key).node_ids.push(r.node_id);
  }
  return [...groups.values()];
}

function overrideGroups(rows) {
  const groups = new Map();
  for (const r of rows) {
    const changes = r.changes.map(({ name, before, after, unit }) => ({ name, before, after, unit }));
    const key = JSON.stringify(changes);
    if (!groups.has(key)) groups.set(key, { changes, node_ids: [] });
    groups.get(key).node_ids.push(r.node_id);
  }
  return [...groups.values()];
}

/** Proposal receipts from preview, bind_model_version, batch_override and aw_project. */
export function proposalReceipt(v) {
  if (!v || typeof v !== "object" || !v.proposal_id) return v;
  let out = omit(v, ["topology", "layout", "base_hash", "owner", "source", "document_hash"]);
  out = capLines(out, "topology_review", REVIEW_LINES);
  if (Array.isArray(v.binding_batch))
    out = { ...omit(out, ["binding_batch"]), bound_pools: v.binding_batch.length, binding_groups: bindingGroups(v.binding_batch) };
  if (Array.isArray(v.override_batch))
    out = { ...omit(out, ["override_batch"]), overridden_pools: v.override_batch.length, override_groups: overrideGroups(v.override_batch) };
  return out;
}

/** UDM draft receipts: the agent already holds the candidate it just wrote. */
export function draftReceipt(args, v) {
  if (!v || typeof v !== "object") return v;
  if (Array.isArray(v.drafts)) return v;
  const echo = v.author !== "agent" || (args?.mode === "udm_draft" && args.candidate === undefined);
  if (echo || !v.candidate) return omit(v, ["author"]);
  const c = v.candidate;
  return { ...omit(v, ["candidate", "author"]),
    candidate_summary: { name: c.name, schema_version: c.schema_version ?? "v1",
      components: c.components?.length ?? 0, parameters: c.parameters?.length ?? 0, processes: c.processes?.length ?? 0 } };
}

/** Hydraulic preflight: a passing check lists only the edges that need attention. */
export function hydraulicsReceipt(v) {
  if (!v || typeof v !== "object" || !Array.isArray(v.flows) || v.flows.length <= FLOW_ROWS) return v;
  const varying = v.flows.filter((f) => f.rule !== "fixed" || f.min !== f.max);
  const shown = (v.valid ? varying : v.flows).slice(0, FLOW_ROWS);
  return { ...v, flows: shown, flows_omitted: v.flows.length - shown.length,
    flows_hint: "按 node_ids 过滤可读相关水力边" };
}

const RUN_DROP = ["owner", "job_id", "dsh_job_id", "model_sha256", "result_sha256", "compute_sha256", "plugin_version"];

/** aw_run start/status receipts keep what the next call and the answer need. */
export function runReceipt(args, v) {
  if (!v || typeof v !== "object") return v;
  if (args?.action === "start" || (args?.action === "status" && args.run_id)) return omit(v, RUN_DROP);
  if (args?.action === "run" && v.started) return { ...v, started: omit(v.started, RUN_DROP) };
  if (args?.action === "status" && Array.isArray(v.runs))
    return { ...v, runs: v.runs.map((r) => omit(r, RUN_DROP)) };
  return v;
}

const SOURCE_DROP = ["job_id", "artifact_id", "object_key", "job_sha256", "model_sha256"];

/** Result queries: provenance stays citable (run, revision, digest) without storage keys. */
export function resultReceipt(v) {
  if (!v || typeof v !== "object" || !Array.isArray(v.sources)) return v;
  return { ...v, sources: v.sources.map((s) => (s && typeof s === "object" ? omit(s, SOURCE_DROP) : s)) };
}

export const render = {
  batch: (_args,v) => json(v),
  model: (args, v) => json(args?.view === "hydraulics" ? hydraulicsReceipt(v) : v),
  update: (args, v) => json(["udm_draft", "udm_validate"].includes(args?.mode) ? draftReceipt(args, v) : proposalReceipt(v)),
  project: (_args, v) => json(proposalReceipt(v)),
  run: (args, v) => json(runReceipt(args, v)),
  result: (_args, v) => json(resultReceipt(v)),
};
