import assert from "node:assert/strict";
import test from "node:test";
import { verifyDiagnostics } from "../host/run-diagnostics.js";
import { runReceipt } from "../host/agent-receipt.js";

const job = {metadata:{grid_accuracy:1},payload:{nodes:[{node_id:"R1"}], parameters:{
  solver_method:"bdf_sparse", tolerance:1e-5, hours:1, steps_per_hour:1},
  component_schema:{components:["A"],unit:"mg/L"}}};
const issue = {kind:"negative_concentration",index:1,time_h:1,node_id:"R1",component:"A",
  unit:"mg/L",value:-2,threshold:-10*1e-5};
const rounds = ["discarded","valid","valid"].map((status,i) => ({
  status, tolerance:i === 0 ? 1e-5 : i === 1 ? 1e-5/10 : 1e-5/10/10, nfev:2, elapsed_ms:1,
  ...(i === 0 && {issue}), ...(i === 2 && {max_grid_fraction:.1}),
}));
const grid = {attempts:rounds, requested_atol:1e-5, requested_rtol:1e-5, local_tolerance:rounds[2].tolerance,
  refinements:2,nfev:6,first_discarded:issue,reason:"converged",max_grid_fraction:.1};
const success = {status:"succeeded",summary:{nfev:6,solver_method:"BDF",grid_accuracy:grid}};

test("BDF diagnostics survive the agent projection and require matching consecutive solutions", () => {
  const output = {grid_accuracy:verifyDiagnostics(job, success)};
  assert.deepEqual(runReceipt({action:"status",run_id:"r"},{output}).output.grid_accuracy,grid);
  for (const change of [g=>g.attempts.splice(1,1),g=>g.attempts[2].max_grid_fraction=1.1,
    g=>g.first_discarded.unit="kg",g=>g.first_discarded.node_id="other",g=>g.first_discarded.threshold=-1,
    g=>g.attempts[1].nfev++,g=>g.requested_atol=1,g=>delete g.attempts]) {
    const result = structuredClone(success);
    change(result.summary.grid_accuracy);
    assert.throws(()=>verifyDiagnostics(job,result),{code:"ARTIFACT_INVALID"});
  }
});

test("older aggregate metrics have no invented attempts, failure locations must match frozen axes", () => {
  const old = {...job,metadata:{}};
  assert.equal(verifyDiagnostics(old,{status:"succeeded",summary:{grid_accuracy:{refinements:1}}}),undefined);
  assert.throws(()=>verifyDiagnostics(old,{status:"failed",summary:{numerical_issue:{...issue,index:0}}}),
    {code:"ARTIFACT_INVALID"});
});
