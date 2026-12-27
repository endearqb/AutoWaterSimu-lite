import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { Projects,digest,writeJson } from "../host/projects.js";
import { locations } from "../host/bootstrap.js";
import { Runs } from "../host/runs.js";
import { workerExit } from "../host/worker.js";
import { requireOwner, requireOwnerTurn } from "../host/admission.js";
import { ResultReader } from "../host/result-reader.js";

function prepared(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"aw-jobs-"));
  const projects = new Projects(locations({DSH_HOME:tmp}).root);
  const entry = projects.createWorkspace("owner",digest("test"));
  writeJson(path.join(projects.root,".aw-writer.lock"),{nonce:"test"});
  const checks = [], jobs = [], completions = [];
  const reply = text => ({readFrom:()=>({text,lossy:false})});
  const ctx = {
    subprocess:{spawn({signal,argv}) {
      if (argv.includes("--self-check")) {
        checks.push(signal);
        return {done:Promise.resolve({exitCode:0}),collected:{stdout:reply(JSON.stringify({
          engine:"numpy",worker_version:"test",numpy:"1.26.4",scipy:"1.16.1"}))}};
      }
      const task = Promise.withResolvers();
      const result = {done:task.promise,waitForExit:async()=>true,collected:{stderr:reply(""),stdout:reply("")}};
      completions.push((exitCode,text) => {
        result.collected.stdout = reply(text);
        task.resolve({exitCode});
      });
      return result;
    }},
    jobs:{
      start({run}) {jobs.push(run({id:"dsh-job",append(){}})); return "dsh-job";},
      wait(){return jobs.at(-1).done;},
      kill(){jobs.at(-1).cancel();},
    },
  };
  projects.runtime = ()=>({python:process.execPath});
  const runs = new Runs(ctx,projects);
  t.after(async()=>{
    completions.forEach(f=>f(1,""));
    await Promise.all([runs.close(),projects.close()]);
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  const prepare = (args={},signal)=>runs.prepare(entry,{model_id:entry.projectId,expected_revision:projects.read(entry).revision,...args},signal);
  const start = r => runs.start(entry,r.run_id,r.job_sha256);
  return {ctx,projects,entry,runs,checks,jobs,completions,prepare,start};
}

test("preflights coalesce only within one active grant and one computation revision",async t=>{
  const {projects,entry,checks,prepare,start,jobs} = prepared(t);
  projects.enableFullAuto(entry,entry.projectId);
  const [first,other] = await Promise.all([prepare(),prepare()]);
  assert.equal(first.run_id,other.run_id);
  assert.equal(checks.length,1);
  projects.setApplyMode(entry,"confirm");
  projects.enableFullAuto(entry,entry.projectId);
  await assert.rejects(start(first),{code:"AUTHORIZATION_CHANGED"});
  const reviewed = await prepare();
  assert.notEqual(reviewed.run_id,first.run_id);
  const layout = projects.read(entry);
  layout.editor.nodes[1].position.x += 10;
  projects.commit(entry,layout,[],true);
  assert.equal((await prepare()).run_id,reviewed.run_id);
  const model = projects.read(entry);
  model.editor.nodes[0].data.COD += 1;
  projects.commit(entry,model,[],true);
  await assert.rejects(start(reviewed),{code:"REVISION_CONFLICT"});
  assert.equal(jobs.length,0);
});

test("revoke and regrant during preflight invalidates late self-check and leaves no ticket",async t=>{
  const {projects,entry,prepare,runs,checks} = prepared(t);
  const checking = prepare();
  projects.enableFullAuto(entry,entry.projectId);
  projects.setApplyMode(entry,"confirm");
  await assert.rejects(checking,{code:"AUTHORIZATION_CHANGED"});
  assert(checks[0].aborted);
  assert.equal(runs.intents.size,0);
});

test("only workbench runs collect their DSH completion, including a wait that expires during shutdown",async t=>{
  const {ctx,entry,prepare,runs,start,jobs,completions} = prepared(t);
  const waiting = t.mock.method(ctx.jobs,"wait");
  waiting.mock.mockImplementationOnce(async()=>({status:"stopping"}));
  const manual = await prepare();
  const record = await start(manual);
  await start(manual);
  assert.equal(record.status,"running");
  assert.deepEqual(waiting.mock.calls.map(call=>call.arguments),[
    ["dsh-job",record.time_limit_sec*1000,entry.sessionId],
    ["dsh-job",record.time_limit_sec*1000,entry.sessionId],
  ]);
  await runs.stop(entry,manual.run_id);
  completions[0](1,"");
  await jobs[0].done;
  const chat = await prepare();
  await runs.start(entry,chat.run_id,chat.job_sha256,{callId:"chat",rootCallId:"chat"});
  assert.equal(waiting.mock.callCount(),2);
  completions[1](1,"");
  await jobs[1].done;
});

test("start is idempotent and cancel wins over late output",async t=>{
  const {entry,prepare,runs,start,jobs,completions} = prepared(t);
  const r = await prepare();
  await start(r); await start(r);
  assert.equal(jobs.length,1);
  await runs.stop(entry,r.run_id);
  completions[0](0,"{}");
  await jobs[0].done;
  const record = await runs.status(entry,r.run_id);
  assert.equal(record.status,"cancelled");
  assert.equal(record.result_sha256,undefined);
  assert(!fs.existsSync(path.join(runs.record(entry,r.run_id).dir,"result.json")));
  await assert.rejects(runs.query(entry,"run-result",{run_id:r.run_id}),{code:"RESULT_UNAVAILABLE"});
});

test("timeout, process failure, malformed report and unverified artifact are distinct",async t=>{
  const {entry,prepare,runs,start,jobs,completions} = prepared(t);
  for (const [exitCode,content,code] of [[7,"","WORKER_PROCESS_EXIT"],[0,"!!","WORKER_REPORT_INVALID"],[0,"{}","ARTIFACT_INVALID"]]) {
    const r = await prepare();
    await start(r);
    completions.at(-1)(exitCode,content);
    await jobs.at(-1).done;
    const record = await runs.status(entry,r.run_id);
    assert.equal(record.error.code,code);
  }
  const r = await prepare({time_limit_sec:1});
  await start(r);
  await new Promise(resolve=>setTimeout(resolve,1050));
  completions.at(-1)(0,"{}");
  await jobs.at(-1).done;
  assert.equal((await runs.status(entry,r.run_id)).status,"timed_out");
});

test("Windows waits for the managed process, handles a sealed report and limits the wait",async()=>{
  let calls = 0;
  const proc = {done:Promise.resolve({exitCode:0}),waitForExit:async signal=>{
    calls++;
    assert(signal instanceof AbortSignal);
    throw Error("job teardown failed");
  }};
  assert.equal((await workerExit(proc,undefined,"win32")).exitCode,0);
  assert.equal(calls,1);
  proc.waitForExit = async()=>false;
  await assert.rejects(workerExit(proc,undefined,"win32"),{code:"WORKER_EXIT_TIMEOUT"});
});

test("setup requires an owner peer or the current owner's own turn, also after approval",async()=>{
  const signal = new AbortController().signal;
  requireOwner({principal:{kind:"owner"},signal});
  for (const kind of [undefined,"remote","guest"])
    assert.throws(()=>requireOwner({principal:{kind},signal}),{code:"OWNER_REQUIRED"});
  let start = 0;
  const events = [{type:"turn/start"},{type:"user/message",data:{source:{kind:"user"}}}];
  const ctx = {agents:{turnBoundaryOf:()=>({openTurnStartSeq:start})}};
  const session = {readEvents:async()=>events,isOwnSeq:()=>true};
  const check = ()=>requireOwnerTurn(ctx,{agent:{session},signal});
  assert.equal(await check(),0);
  events[1].data.source.principal={kind:"remote"};
  await assert.rejects(check(),{code:"OWNER_REQUIRED"});
  start = null;
  await assert.rejects(check(),{code:"OWNER_REQUIRED"});
});

test("aborted queued queries cannot publish late answers or occupy the verification lane",async()=>{
  const reader = new ResultReader();
  try {
    const cancel = new AbortController();
    const first = reader.read({op:"unknown"},cancel.signal);
    const second = reader.read({op:"unknown"},cancel.signal);
    cancel.abort();
    await Promise.all([first,second].map(p=>assert.rejects(p,{code:"CANCELLED"})));
    await assert.rejects(reader.verify({op:"verify",text:"invalid"}),{code:"WORKER_REPORT_INVALID"});
  } finally {
    await reader.close();
  }
  await assert.rejects(reader.read({op:"unknown"}),{code:"HOST_STOPPING"});
});
