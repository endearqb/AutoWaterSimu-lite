import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { locations } from "../host/bootstrap.js";
import { Projects, digest } from "../host/projects.js";
import { buildJob } from "../host/build-job.js";

test("preview, reject and repeatedly create the complete UDM example", t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aw-lite-example-"));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const projects = new Projects(locations({DSH_HOME: base}).root);
  const entry = projects.createWorkspace("example-test", digest("test capability"), undefined, "udm_blank");
  const bytes = fs.readFileSync(new URL("../examples/UDM开环BSM1项目.json", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "f27010ee2707beb03d797c64f5c78c9052ca13357aac2b7addc3142243a17a2b");
  const example = JSON.parse(bytes);
  // A new project reuses kinetics and bindings, while approvals belong to the original revision.
  const workspace = structuredClone(example.udm_workspace);
  delete workspace.receipt;
  for (const binding of Object.values(workspace.bindings)) delete binding.applied_digest;
  function preview() {
    const {project_id, revision} = projects.read(entry);
    return projects.previewProject(entry, { action: "create", template_id: "udm_bsm1_example",
      project_id, expected_revision:revision, expected_generation:projects.catalog(entry).generation });
  }
  const rejected = preview();
  assert.equal(rejected.preview.bsm1_example, true);
  assert.equal(rejected.preview.bsm1_open_steady, false);
  assert.equal(rejected.preview.nodes.length, 18);
  assert.equal(rejected.preview.edges.length, 28);
  assert.equal(projects.catalog(entry).items.length, 1);
  projects.decide(entry, rejected.proposal_id, "reject", rejected.digest);
  assert.equal(projects.catalog(entry).active, entry.projectId);
  const ids = new Set([entry.projectId, example.project_id]);
  for (let i = 0; i < 2; i++) {
    const proposal = preview();
    projects.decide(entry, proposal.proposal_id, "approve", proposal.digest);
    const model = projects.read(entry);
    assert(!ids.has(model.project_id));
    ids.add(model.project_id);
    assert.equal(model.revision, 1);
    assert.equal(model.model_family, "udm");
    assert.deepEqual(model.editor, example.editor);
    assert.deepEqual(model.udm_workspace, workspace);
    const {job} = buildJob(model, {id:"example", now:new Date().toISOString(), owner:"example-test", seconds:600});
    assert.equal(job.payload.nodes.filter(n => n.node_type === "udm" && n.udm_processes.length).length, 5);
  }
  const reopened = new Projects(projects.root);
  assert.deepEqual(reopened.read(entry).udm_workspace.bindings, workspace.bindings);
});

test("Lite offers four open examples and retains the blank UDM entry", t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aw-lite-clarifier-"));
  t.after(() => fs.rmSync(base, {recursive:true, force:true}));
  const projects = new Projects(locations({DSH_HOME:base}).root);
  const entry = projects.createWorkspace("preview", digest("preview"), undefined, "udm_blank");
  const overview = projects.overview(entry, projects.read(entry));
  assert.deepEqual(overview.templates.map(x => x.id),
    ["udm_bsm1_example", "clarifier_1d", "clarifier_3x3", "mixed_tank", "udm_blank"]);
  for (const [template_id, nodes, pipes, transfers, points] of [
    ["clarifier_1d", 13, 12, 9, 289],
    ["clarifier_3x3", 12, 15, 18, 2881],
    ["mixed_tank", 3, 2, 0, 241],
  ]) {
    const {project_id,revision} = projects.read(entry);
    const args = {action:"create", template_id, project_id, expected_revision:revision,
      expected_generation:projects.catalog(entry).generation};
    const draft = projects.previewProject(entry, args);
    const {preview} = draft;
    assert.equal(preview.nodes.length, nodes);
    assert.equal(preview.edges.length, pipes + transfers);
    assert.equal(preview.capacity.transfer_edges, transfers);
    assert.equal(preview.capacity.save_points, points);
    assert(preview.capacity.within_budget);
    assert.equal(preview.bsm1_open_steady, false);
    projects.decide(entry, draft.proposal_id, "reject", draft.digest);
    assert.equal(projects.catalog(entry).active, project_id);
    const next = projects.previewProject(entry, args);
    projects.decide(entry, next.proposal_id, "approve", next.digest);
    const model = projects.read(entry);
    assert.notEqual(model.project_id, project_id);
    assert.equal(model.revision, 1);
    assert.equal(model.editor.name, preview.name);
    if (transfers) {
      assert.equal(model.model_family, "udm");
      assert.deepEqual(preview.nodes.map(n => n.position), model.editor.nodes.map(n => n.position));
      assert.equal(model.editor.metadata.template_source, template_id);
    }
    const {job} = buildJob(model, {id:template_id, now:new Date().toISOString(), owner:"preview", seconds:600});
    const {payload} = job;
    assert.equal(payload.nodes.length, nodes);
    assert.equal(payload.edges.length, pipes);
    assert.equal((payload.formula_transfers ?? []).flatMap(g => g.edges).length, transfers);
    assert.equal(payload.metadata?.benchmark, undefined);
    assert.equal(payload.controls, undefined);
    if (template_id === "clarifier_1d") {
      assert.equal(payload.edges.find(e => e.source_node_id === "feed").target_node_id, "L5");
      assert.equal(payload.nodes.filter(n => n.initial_volume === 600).length, 10);
    }
  }
});
