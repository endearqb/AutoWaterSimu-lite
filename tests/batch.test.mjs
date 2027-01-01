import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {fixture,table} from "./batch-host.mjs";
import {createBackup,inspectBackup} from "../host/backup-data.js";
import {editTopology} from "../host/topology.js";
import {templateDocument} from "../host/templates.js";
import {templateBindings,udmSeed} from "../host/udm.js";
import {componentFields} from "../shared/document.js";
import {writeJson} from "../host/projects.js";
import {loadBatch,validatePlanFiles,member} from "../host/batch-files.js";
import {registerBatch} from "../host/batch-tool.js";

function restoreFiles(file,files){
  const folder=path.join(path.dirname(file),"restored");
  for(const [name,raw] of files) {
    fs.mkdirSync(path.dirname(path.join(folder,name)),{recursive:true});
    fs.writeFileSync(path.join(folder,name),raw);
  }
  return folder;
}
const physical={skip:!process.env.AW_PYTHON};
test("20 条历史分页按编号衔接，统计成功次数，隔离其他会话",t=>{
  const {runs,entry,file}=fixture(t);
  const dir=path.join(path.dirname(file),"runs");
  for(let i=0;i<46;i++) {
    const id=randomUUID();
    fs.mkdirSync(path.join(dir,id),{recursive:true});
    writeJson(path.join(dir,id,"run.json"),{run_id:id,owner:i===0?"other":entry.sessionId,
      created_at:new Date(1000*Math.floor(i/2)).toISOString(),status:i%2?"succeeded":"failed"});
  }
  const a=runs.historyPage(entry);
  const b=runs.historyPage(entry,a.runs.at(-1).run_id);
  const c=runs.historyPage(entry,b.runs.at(-1).run_id);
  assert.deepEqual([a.total,a.runs.length,b.runs.length,c.runs.length],[45,20,20,5]);
  assert.equal(new Set([...a.runs,...b.runs,...c.runs].map(r=>r.run_id)).size,45);
  assert.equal(runs.historyPage(entry,undefined,true).total,23);
  assert.throws(()=>runs.historyPage(entry,randomUUID()),{code:"STALE_REFERENCE"});
});
test("DSH 整批批准一次，冻结独立工况、汇总、补算并恢复至新项目",physical,async t=>{
  const {projects,entry,call,req,cmd,base,jobs,file,runs}=fixture(t);
  const before=fs.readFileSync(file,"utf8"),plan=table(2);
  plan.metrics=[{id:"feed",op:"final",metric:"node",object_id:"n_in",component:"COD"}];
  let approvals=0;
  const [tool]=registerBatch({tools:{register(){}},get:()=>({request:async()=>{approvals++;return "allowed-once";}})},runs,projects);
  const request=req("run",plan);
  const response=await tool.execute(request,{agent:{id:entry.sessionId},callId:randomUUID()});
  assert.equal(response.accepted,true,JSON.stringify(response));
  const {sim_batch_id}=response;
  assert.equal(approvals,1);
  assert.equal((await jobs[0].done).status,"completed");
  assert.equal(jobs.length,1);
  assert.equal(fs.readFileSync(file,"utf8"),before);
  const output=await call({action:"results",sim_batch_id,view:"summary"});
  assert.deepEqual(output.rows.map(r=>r.values),[[2],[3]]);
  const next=await call(cmd("run",{...base,source_sim_batch_id:sim_batch_id,case_ids:["r1"]}),
    {approve:async()=>"allowed-once"});
  assert.equal(next.accepted,true,JSON.stringify(next));
  assert.equal((await jobs[1].done).status,"completed");
  const {bytes,summary}=createBackup(path.dirname(file));
  assert.equal(summary.batches,2);
  const restored=await inspectBackup(bytes,"new-session");
  const folder=restoreFiles(file,restored.files);
  const batch=loadBatch(folder,sim_batch_id,{sessionId:"new-session"},JSON.parse(restored.files.get("model.json")).project_id);
  validatePlanFiles(batch);
  assert.equal(member(batch,1).r.owner,"new-session");
  assert.equal(member(batch,1).r.status,"succeeded");
  assert.deepEqual((await runs.batches.results(entry,{project_id:entry.projectId,sim_batch_id,view:"state",
    node_ids:["n_in"],components:["COD"]},["owner"])).rows.map(r=>r.values),[[2],[3]]);
});
test("预检失败及取消都不会改动正式模型，取消后恢复只保留历史",physical,async t=>{
  const {call,req,cmd,file,runs,jobs,status}=fixture(t);
  const before=fs.readFileSync(file,"utf8"),plan=table(2);
  plan.rows[1].values=[-2];
  const invalid=await call(req("run",plan));
  assert.equal(invalid.state,"check_failed");
  assert.equal(jobs.length,0);
  const resp=await call(req("run",table(2)),{approve:async()=>"allowed-once"});
  await call(cmd("cancel",{target:"execution",sim_batch_id:resp.sim_batch_id}));
  await jobs[0].done;
  assert.equal((await status(resp.sim_batch_id)).state,"cancelled");
  assert.equal(fs.readFileSync(file,"utf8"),before);
  assert(!runs.active);
  const {bytes}=createBackup(path.dirname(file));
  await inspectBackup(bytes,"new-session");
});
test("真实 CPU 水温、水龄、检查衔接、严格续算与改变工艺后继承初值，可完整备份",physical,async t=>{
  const {runs,projects,entry,file,jobs}=fixture(t);
  const model=projects.read(entry);
  const fields=[...componentFields(model.editor),
    {key:"Temp",label:"水温",quantity_class:"intensive",quantity:"temperature",unit:"°C",range:{min:-10,max:45}},
    {key:"Age",label:"水龄",quantity_class:"intensive",quantity:"water_age",unit:"h"}];
  editTopology(model,[{kind:"set_components",id:"project",fields},
    {kind:"fill_missing_initials",id:"project",node_ids:model.editor.nodes.map(n=>n.id),values:{Temp:-2,Age:0}}]);
  writeJson(file,model);
  const args={model_id:model.project_id,expected_revision:model.revision,expected_generation:0};
  async function run(request){
    const review=await runs.prepare(entry,request);
    await runs.start(entry,review.run_id,review.job_sha256,{callId:randomUUID()});
    const result=await jobs.at(-1).done;
    assert.equal(result.status,"completed",JSON.stringify(await runs.status(entry,review.run_id)));
    return review.run_id;
  }
  const parent_run_id=await run(args);
  const restored=await runs.query(entry,"run-result",{mode:"state",run_id:parent_run_id});
  assert.equal(restored.ok,true);
  const next={...args,parent_run_id};
  assert.equal((await runs.checkContinuation(entry,next)).compatible,true);
  await run(next);
  model.editor.nodes.find(n=>n.type==="tank").data.volume*=2;
  model.revision++;
  writeJson(file,model);
  const changed={...next,expected_revision:model.revision};
  assert.equal((await runs.checkContinuation(entry,changed)).compatible,false);
  await run({...changed,parent_mode:"seed"});
  const {bytes}=createBackup(path.dirname(file));
  const backup=await inspectBackup(bytes,"new-session");
  assert.equal(backup.preview.backup.results,3);
});
test("独立工况失败后继续其余行，重复请求不会再次执行，恢复保留逐行结果",physical,async t=>{
  const {call,req,file,runs,jobs,status}=fixture(t);
  const execute=runs.execute.bind(runs);
  runs.execute=(dir,run,handle,slot)=>{
    if(run.case_id!=="r0") return execute(dir,run,handle,slot);
    Object.assign(run,{status:"failed",finished_at:new Date().toISOString(),error:{code:"WORKER_FAILED",message:"fixture"}});
    writeJson(path.join(dir,"run.json"),run);
    return {done:Promise.resolve({status:"failed"})};
  };
  const request=req("run",table(2));
  const {sim_batch_id}=await call(request,{approve:async()=>"allowed-once"});
  await jobs[0].done;
  const state=await status(sim_batch_id);
  assert.equal(state.state,"partial",JSON.stringify(state));
  const out=await call({action:"results",sim_batch_id,view:"state",node_ids:["n_in"],components:["COD"]});
  assert.equal(out.rows[0].execution_status,"failed");
  assert.deepEqual(out.rows[1].values,[3]);
  assert.equal((await call(request)).sim_batch_id,sim_batch_id);
  assert.equal(jobs.length,1);
  const {bytes}=createBackup(path.dirname(file));
  const {files}=await inspectBackup(bytes,"new-session");
  const progress=JSON.parse(files.get("batches/"+sim_batch_id+"/progress.json"));
  assert.deepEqual(progress.rows.map(r=>r.status),["failed","succeeded"]);
  assert.equal(progress.dsh_job_id,undefined);
});
test("工作台确认整批时再次核对预检摘要和当前基准，拒绝或失效均不派发",physical,async t=>{
  const {call,req,runs,entry,projects,jobs,file}=fixture(t);
  const denied=await call(req("run",table(1)),{approve:async()=>"denied"});
  assert.equal(denied.state,"rejected");
  const prepared=await call(req("prepare",table(1)));
  assert.equal(prepared.state,"prepared");
  const decide=ref=>runs.batches.decide(entry,ref,"approve");
  await assert.rejects(()=>decide({...prepared,plan_sha256:"0".repeat(64)}),{code:"STALE_REFERENCE"});
  const model=projects.read(entry);
  model.editor.nodes.find(n=>n.id==="n_in").data.COD=220;
  model.revision++;
  writeJson(file,model);
  await assert.rejects(()=>decide(prepared),e=>["REVISION_CONFLICT","STALE_REFERENCE"].includes(e.code));
  assert.equal(jobs.length,0);
});
test("多池 UDM 批次恢复时保留冻结参数并清除旧会话的批准回执",physical,async t=>{
  const {call,req,projects,entry,file,jobs}=fixture(t,{template:"udm_blank"});
  const model=projects.read(entry);
  model.editor=templateDocument("udm_series");
  model.udm_workspace=templateBindings(["R1","R2"].map(id=>[id,udmSeed(model,id)]));
  const digest="a".repeat(64);
  model.udm_workspace.bindings.R1.applied_digest=digest;
  model.udm_workspace.receipt={digest,base_revision:1,draft_revision:1,node_id:"R1"};
  writeJson(file,model);
  const response=await call(req("run",{
    columns:[{id:"k",kind:"udm_parameter",object_ids:["R1","R2"],parameter:"k",unit:"1/h"}],
    rows:[{case_id:"override",values:[0.33]}],
  }),{approve:async()=>"allowed-once"});
  assert(response.accepted,JSON.stringify(response));
  assert.equal((await jobs[0].done).status,"completed");
  const {files}=await inspectBackup(createBackup(path.dirname(file)).bytes,"restored");
  const batch="batches/"+response.sim_batch_id+"/";
  const base=JSON.parse(files.get(batch+"base.json"));
  assert.equal(base.udm_workspace.receipt,undefined);
  assert.equal(base.udm_workspace.bindings.R1.applied_digest,undefined);
  const folder=restoreFiles(file,files);
  const restored=loadBatch(folder,response.sim_batch_id,{sessionId:"restored"},base.project_id);
  validatePlanFiles(restored);
  const row=JSON.parse(files.get("runs/"+member(restored,0).r.run_id+"/model.snapshot.json"));
  for(const id of ["R1","R2"]) assert.equal(row.udm_workspace.bindings[id].parameter_overrides.k,0.33);
});
