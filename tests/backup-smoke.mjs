import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { digest } from "../host/projects.js";
import { appliedCandidate } from "../host/udm.js";
import { decodeBackup, encodeBackup } from "../host/backup-format.js";
import { inspectBackup } from "../host/backup-data.js";

const owner = {principal:{kind:"owner"}};
const base = (projects,entry) => {
  const model = projects.read(entry);
  return {model_id:model.project_id,expected_revision:model.revision,expected_generation:projects.catalog(entry).generation};
};

export async function checkRestore({projects,runs,entry,review,saved,template_id,reading}) {
  const model = projects.read(entry);
  const source = base(projects,entry);
  const run_id = review.run_id;
  const scenario = runs.saveScenario(entry,{run_id,job_sha256:review.job_sha256,name:"已核验原始工况"});
  let preflightOnly;
  if (template_id === "mixed_tank") {
    const intent = await runs.prepare(entry,{...source,time_limit_sec:420});
    preflightOnly = runs.saveScenario(entry,{...intent,name:"只完成预检的工况"});
  }
  const history = runs.history(entry);
  const successful = history.filter(r=>r.status === "succeeded");
  const failed = history.find(r=>r.status === "failed");
  if (failed) {
    // Simulate an unverified partial artifact left by a failed worker.
    const dir = runs.record(entry,failed.run_id).dir;
    fs.writeFileSync(path.join(dir,"result.json"),"partial result");
    fs.writeFileSync(path.join(dir,"artifacts","aborted.log"),"local log");
  }
  const reactor = model.editor.nodes.find(n=>n.type === "udm");
  if (reactor) {
    const candidate = appliedCandidate(model,reactor.id);
    candidate.name = "待复核的反应定义";
    projects.udm.save(entry,{...source,node_id:reactor.id,expected_draft_revision:0,candidate},"human");
  }
  const dest = projects.createWorkspace("restore-"+template_id,digest("different capability"),undefined,"udm_blank");
  const before = projects.read(dest);
  const svc = projects.backups;
  const upload = Buffer.from(await svc.export(entry,source));
  const {files} = await decodeBackup(upload);
  const keys = [...files.keys()];
  if (failed) assert.deepEqual(keys.filter(n=>n.includes(failed.run_id)).map(n=>path.basename(n)).sort(),
    ["job.json","model.snapshot.json","run.json"]);
  for (const key of keys) {
    if (key.endsWith("/job.json")) assert.equal(JSON.parse(files.get(key)).context.requested_by,"aw-lite-portable");
    if (key.endsWith("/run.json")) assert.equal(Object.hasOwn(JSON.parse(files.get(key)),"dsh_job_id"),false);
  }
  const p = await svc.preview(dest,base(projects,dest),{upload});
  assert.equal(p.preview.backup.results,successful.length);
  assert.equal(p.preview.backup.runs,history.length);
  assert.equal(p.preview.backup.drafts,Number(!!reactor));
  assert.equal(p.preview.backup.scenarios,runs.scenarios.list(entry).length);
  assert.deepEqual(projects.read(dest),before);
  const result = await svc.confirm(dest,p,owner,upload);
  const restored = projects.read(dest);
  assert.equal(restored.project_id,result.active_project_id);
  assert.notEqual(restored.project_id,model.project_id);
  assert.deepEqual(projects.read(dest,before.project_id),before);
  assert.deepEqual(projects.read(entry),model);
  assert.equal(restored.revision,model.revision);
  assert.deepEqual(restored.editor,model.editor);
  if (reactor) {
    const draft = projects.state(dest).udm_editor.draft;
    assert.equal(draft.candidate.name,"待复核的反应定义");
    assert.equal(draft.needs_recheck,true);
    assert.equal(draft.owner,dest.sessionId);
    const checkDraft = {...base(projects,dest),node_id:reactor.id,expected_draft_revision:draft.revision};
    await assert.rejects(projects.udm.preview(dest,checkDraft),{code:"DRAFT_CONFLICT"});
    const rebased = projects.udm.save(dest,{...checkDraft,candidate:draft.candidate,rebase:true},"human");
    const reviewed = await projects.udm.preview(dest,{...checkDraft,expected_draft_revision:rebased.revision});
    assert.deepEqual(reviewed.review.issues,[]);
    assert.deepEqual(appliedCandidate(restored,reactor.id),appliedCandidate(model,reactor.id));
  }
  assert.equal(runs.history(dest).length,history.length);
  assert(!runs.intents.has(dest.sessionId));
  for (const {run_id:id} of successful) {
    const original = runs.result(entry,id);
    const copy = runs.result(dest,id);
    assert.equal(copy.job.context.requested_by,dest.sessionId);
    assert.equal(copy.record.model_id,restored.project_id);
    assert.deepEqual(copy.series,original.series);
    assert.deepEqual(copy.artifact,original.artifact);
    if (copy.job.metadata.continuation) {
      const seed = copy.job.metadata.continuation;
      assert.equal(seed.job_sha256,runs.result(dest,seed.run_id).record.job_sha256);
    }
  }
  const [object_id,component] = reading.split(".");
  for (const args of [{mode:"curve"},{mode:"point",index:1},{mode:"frame",index:1}]) {
    const q = {run_id,component,...(args.mode !== "frame" && {object_id}),...args};
    const a = await runs.query(entry,"run-result",q);
    const b = await runs.query(dest,"run-result",q);
    assert.deepEqual(b.rows,a.rows);
    if (args.mode === "point") assert.equal(b.rows[0].a,saved.series.node_data[object_id][component][1]);
  }
  const params = base(projects,dest);
  if (preflightOnly) {
    const intent = await runs.prepare(dest,{...params,scenario_id:preflightOnly.scenario_id});
    assert.equal(intent.time_limit_sec,420);
    assert(!history.some(row=>row.run_id===preflightOnly.run_id));
  }
  const check = await runs.prepare(dest,{...params,scenario_id:scenario.scenario_id});
  assert.equal(check.scenario.name,scenario.name);
  assert.notEqual(check.run_id,run_id);
  const parent = runs.prepare(dest,{...params,parent_run_id:run_id});
  // The negative-feed test deliberately edited the current model after this run.
  if (failed) await assert.rejects(parent,{code:"PARENT_MODEL_CHANGED"});
  else await parent;
  const again = await inspectBackup(Buffer.from(await svc.export(dest,params)),"third-workspace");
  assert.equal(again.preview.backup.results,successful.length);
  assert.equal(again.preview.backup.scenarios,p.preview.backup.scenarios);
  assert.equal(runs.history(dest).length,history.length);
  if (template_id === "mixed_tank") {
    async function corrupt(key,change,expected) {
      const {files} = await decodeBackup(upload);
      const raw = JSON.parse(files.get(key));
      change(raw);
      files.delete(key);
      files.set(key,Buffer.from(JSON.stringify(raw)));
      const forged = encodeBackup(files,source.model_id,"zip");
      await assert.rejects(svc.preview(dest,params,{upload:forged}),e=>e.message.includes(expected),expected);
      assert.deepEqual(projects.read(dest),restored);
    }
    await corrupt("runs/"+run_id+"/artifacts/"+saved.artifact.object_key,s=>s.timestamps[1]=0,run_id);
    await corrupt("runs/"+run_id+"/run.json",r=>r.owner="another session",run_id);
    await corrupt("scenarios/"+scenario.scenario_id+"/job.json",j=>j.payload.nodes=[],scenario.scenario_id);
    await corrupt("scenarios/"+scenario.scenario_id+"/scenario.json",s=>s.model_id=restored.project_id,scenario.scenario_id);
    // A self-consistent rehashed job still conflicts with its named source run if the time limit differs.
    const dir = "scenarios/"+scenario.scenario_id+"/";
    const change = (name,update) => {
      const key = dir+name;
      const value = JSON.parse(files.get(key));
      update(value);
      const data = Buffer.from(JSON.stringify(value));
      files.delete(key);
      files.set(key,data);
      return digest(data);
    };
    const time_limit_sec = 300;
    const job_sha256 = change("job.json",j=>j.execution.time_limit_sec=time_limit_sec);
    change("scenario.json",s=>Object.assign(s,{job_sha256,time_limit_sec}));
    const collision = encodeBackup(files,source.model_id,"zip");
    await assert.rejects(svc.preview(dest,params,{upload:collision}),err=>err.message.includes(scenario.scenario_id) &&
      err.message.includes(run_id) && err.message.includes("冻结输入冲突"));
    assert.deepEqual(projects.read(dest),restored);
  }
  console.log("Verified project backup, cross-workspace history, curve, point, preflight and second backup",template_id);
}
