// Run against the release asset, a local copy of it, or an existing AW_PYTHON.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { locations } from "../host/bootstrap.js";
import { Projects, digest } from "../host/projects.js";
import { acquireWriter } from "../host/lock.js";
import { Setup } from "../host/setup.js";
import { Runs } from "../host/runs.js";
import { packageContext } from "./package-context.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "AW Lite 计算 "));
const locationsForTest = locations({DSH_HOME:root});
const projects = new Projects(locationsForTest.root);
const {ctx, waitForJob} = packageContext();
const runs = new Runs(ctx, projects);
const setup = new Setup(ctx, projects, runs, locationsForTest.compute);
projects.runtime = () => setup.runtime();
projects.engines = setup.engines;
const release = acquireWriter(projects.root);
try {
  setup.start(process.argv[2] ? fs.createReadStream(process.argv[2]) : undefined);
  await setup.work;
  assert.equal(setup.phase, "ready", JSON.stringify(setup.status()));
  const entry = projects.createWorkspace("smoke", digest("test capability"), undefined, "udm_blank");
  const proposal = projects.previewProject(entry, {action:"create", template_id:"udm_bsm1_example",
    project_id:entry.projectId, expected_revision:1, expected_generation:projects.catalog(entry).generation});
  projects.decide(entry, proposal.proposal_id, "approve", proposal.digest);
  const model = projects.read(entry);
  const params = {model_id:model.project_id, expected_revision:model.revision};
  await assert.rejects(runs.prepare(entry, {...params,engine:"worker"}), {code:"UNSUPPORTED_ENGINE"});
  const review = await runs.prepare(entry, params);
  assert.equal(review.engine, "numpy");
  assert.deepEqual(runs.history(entry), []);
  runs.start(entry, review.run_id, review.job_sha256);
  await waitForJob();
  const record = runs.status(entry, review.run_id);
  assert.equal(record.status, "succeeded", JSON.stringify(record.error));
  const saved = runs.result(entry, review.run_id);
  assert.equal(saved.series.timestamps.length, 2401);
  assert.equal(saved.series.timestamps.at(-1), 2400);
  assert.equal(saved.record.job_sha256, review.job_sha256);
  console.log(JSON.stringify({engine:review.worker_version,hours:saved.series.timestamps.at(-1),
    points:saved.series.timestamps.length,artifact:saved.artifact.checksum}));
} finally {
  await setup.close();
  await runs.close();
  release();
  fs.rmSync(root, {recursive:true,force:true});
}
