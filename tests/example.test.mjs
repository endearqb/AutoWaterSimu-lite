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
