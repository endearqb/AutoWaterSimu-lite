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
import { checkRestore } from "./backup-smoke.mjs";
import { packageContext } from "./package-context.mjs";

const baseline = JSON.parse(fs.readFileSync(new URL("./p0-baseline.json", import.meta.url)));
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
  for (const [template_id, hours, points] of [
    ["mixed_tank", 4, 241],
    ["udm_bsm1_example", 2400, 2401],
    ["clarifier_1d", 24, 289],
    ["clarifier_3x3", 24, 2881],
  ]) {
    const current = projects.read(entry);
    const proposal = projects.previewProject(entry, {action:"create", template_id,
      project_id:current.project_id, expected_revision:current.revision, expected_generation:projects.catalog(entry).generation});
    projects.decide(entry, proposal.proposal_id, "approve", proposal.digest);
    const model = projects.read(entry);
    const params = {model_id:model.project_id, expected_revision:model.revision};
    await assert.rejects(runs.prepare(entry, {...params,engine:"worker"}), {code:"UNSUPPORTED_ENGINE"});
    const review = await runs.prepare(entry, params);
    assert.equal(review.engine, "numpy");
    assert.equal(review.time_limit_sec, 600);
    assert.deepEqual(runs.history(entry), []);
    await runs.start(entry, review.run_id, review.job_sha256);
    await waitForJob();
    const record = await runs.status(entry, review.run_id);
    assert.equal(record.status, "succeeded", JSON.stringify(record.error));
    const saved = runs.result(entry, review.run_id);
    assert.equal(saved.series.timestamps.length, points);
    assert.equal(saved.series.timestamps.at(-1), hours);
    assert.equal(saved.record.job_sha256, review.job_sha256);
    const nodes = saved.series.node_data;
    const expected = baseline.examples[template_id];
    assert.deepEqual(saved.job.payload.parameters, expected.parameters);
    assert.equal(saved.job.payload.component_schema.unit, "mg/L");
    for (const [key, values] of Object.entries(expected.readings)) {
      const [node, component] = key.split(".");
      for (const [i, index] of expected.index.entries()) {
        const value = nodes[node][component][index];
        assert(Math.abs(value - values[i]) <= expected.tolerance,
          template_id + " " + key + "[" + index + "] " + value + " vs " + values[i]);
      }
    }
    if (template_id === "mixed_tank") {
      saved.series.timestamps.forEach((t,i) =>
        assert(Math.abs(nodes.n_tank.COD[i] - 10*(1-Math.exp(-10*t))) < expected.tolerance));
    } else {
      assert.equal(saved.replay.passed, true);
      const grid = record.output.grid_accuracy;
      assert.equal(grid.reason, "converged");
      assert(grid.attempts.length >= 2 && grid.max_grid_fraction <= 1);
      assert.deepEqual(grid.attempts.slice(-2).map(r => r.status), ["valid","valid"]);
    }
    if (process.env.AW_TEST_SNAPSHOT_DIR)
      fs.writeFileSync(path.join(process.env.AW_TEST_SNAPSHOT_DIR, template_id+".json"), JSON.stringify(saved));
    if (template_id === "mixed_tank") {
      const args = {run_id:review.run_id,mode:"frame",index:1,component:"COD"};
      const original = await runs.query(entry,"run-result",args);
      const continuation = await runs.prepare(entry,{...params,parent_run_id:review.run_id});
      const {dir} = runs.record(entry,review.run_id);
      const artifact = path.join(dir,"artifacts",saved.artifact.object_key);
      const bytes = fs.readFileSync(artifact);
      try {
        // Use only this temporary test workspace. Cached reads must still verify the bytes.
        fs.writeFileSync(artifact,bytes.subarray(0,bytes.length-1));
        await assert.rejects(runs.query(entry,"run-result",args),{code:"ARTIFACT_INVALID"});
        await assert.rejects(runs.start(entry,continuation.run_id,continuation.job_sha256),{code:"ARTIFACT_INVALID"});
        assert.equal((await runs.status(entry,review.run_id)).status,"failed");
      } finally {
        fs.writeFileSync(artifact,bytes);
      }
      assert.deepEqual(await runs.query(entry,"run-result",args),original);
      await runs.start(entry,continuation.run_id,continuation.job_sha256);
      await waitForJob();
      assert.equal((await runs.status(entry,continuation.run_id)).status,"succeeded");
      const child = runs.result(entry,continuation.run_id);
      const initial = child.job.payload.nodes.find(n=>n.node_id === "n_tank").initial_concentrations.COD;
      assert.equal(initial,nodes.n_tank.COD.at(-1));
      // LSODA's dense output at t=0 can differ from its exact initial input by one ULP.
      assert(Math.abs(child.series.node_data.n_tank.COD[0]-initial) <= 1e-12*Math.max(1,Math.abs(initial)));
      const scenario = runs.saveScenario(entry,{...continuation,name:"续算工况"});
      const replay = await runs.prepare(entry,{...params,scenario_id:scenario.scenario_id});
      await runs.start(entry,replay.run_id,replay.job_sha256);
      await waitForJob();
      assert.equal((await runs.status(entry,replay.run_id)).status,"succeeded");
      // An impossible negative feed exhausts retries. No failed state can seed a new run.
      model.editor.edges[0].data.concentration_transform.COD.b = -11;
      model.editor.metadata.calculationParameters.solver_method = "bdf_sparse";
      projects.commit(entry,model,[],true);
      const failure = await runs.prepare(entry,{...params,expected_revision:model.revision});
      await runs.start(entry,failure.run_id,failure.job_sha256);
      await waitForJob();
      const failed = await runs.status(entry,failure.run_id);
      assert.equal(failed.status,"failed");
      assert.equal(failed.error.code,"WORKER_FAILED",JSON.stringify(failed.error));
      assert.equal(failed.error.context.kind,"negative_concentration");
      assert.equal(failed.error.context.node_id,"n_tank");
      assert.equal(failed.grid_accuracy.reason,"invalid_state");
      assert.equal(failed.grid_accuracy.first_discarded.index,1);
      assert.equal(failed.grid_accuracy.attempts.at(-1).status,"failed");
      assert.equal(failed.output,undefined);
      assert.deepEqual(fs.readdirSync(path.join(runs.record(entry,failure.run_id).dir,"artifacts")),[]);
      await assert.rejects(runs.prepare(entry,{...params,expected_revision:model.revision,parent_run_id:failure.run_id}),
        {code:"RESULT_UNAVAILABLE"});
      console.log("Verified continuation, corruption detection, recovery and rejected BDF candidates.");
    }
    if (template_id === "udm_bsm1_example") {
      const {benchmark} = await runs.query(entry,"run-result",{mode:"bsm1",run_id:review.run_id});
      assert.equal(benchmark.passed,true);
      assert.equal(benchmark.matched,108);
      assert.equal(benchmark.total,108);
      console.log("BSM1 steady reference matched 108/108.");
    }
    if (template_id === "clarifier_1d") assert(nodes.L10.X_I.at(-1) > nodes.L1.X_I.at(-1));
    if (template_id === "clarifier_3x3") {
      // Outlets have no stored state. Query the flow-weighted readings shown on the result canvas.
      const {rows} = await runs.query(entry, "run-result", {mode:"frame", run_id:review.run_id, component:"TSS", time_h:hours});
      const outlet = id => rows.find(r => r.kind === "node" && r.id === id).a;
      assert(Math.abs(outlet("waste") - 7442.69) < 0.1);
      assert(Math.abs(outlet("eff") - 64.01) < 0.1);
      assert.equal(nodes.C3L1.tracer[0], 0);
      assert(nodes.C3L1.tracer.at(-1) > 0 && nodes.C3L1.tracer.at(-1) <= 20.001);
    }
    await checkRestore({projects,runs,entry,review,saved,template_id,reading:Object.keys(expected.readings)[0]});
    console.log(JSON.stringify({template_id,engine:review.worker_version,hours,points,artifact:saved.artifact.checksum}));
  }
} finally {
  await setup.close();
  await runs.close();
  await projects.close();
  release();
  fs.rmSync(root, {recursive:true,force:true});
}
