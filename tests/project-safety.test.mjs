import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Projects, digest, writeJson } from "../host/projects.js";
import { locations } from "../host/bootstrap.js";
import { templateDocument } from "../host/templates.js";
import { udmSeed } from "../host/udm.js";
import { settle } from "../host/apply-mode.js";
import { applyWithApproval } from "../host/proposal-approval.js";

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"aw-safe-"));
  const projects = new Projects(locations({DSH_HOME:tmp}).root);
  const entry = projects.createWorkspace("test",digest("test"),undefined,"udm_blank");
  const area = projects.area(entry);
  const file = projects.file(entry,entry.projectId);
  const args = (action, extra={}) => {
    const {project_id,revision} = projects.read(entry);
    return {project_id, action, expected_revision:revision,expected_generation:projects.catalog(entry).generation,...extra};
  };
  const run = (action, extra) => {
    const p = projects.previewProject(entry,args(action,extra));
    return projects.decide(entry,p.proposal_id,"approve",p.digest);
  };
  t.after(async () => {
    await projects.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  return {projects,entry,area,file,args,run};
}

function failRename(t, target) {
  const rename = fs.renameSync;
  return t.mock.method(fs,"renameSync",(from,to) => {
    if (to === target) throw Object.assign(Error("disk full"),{code:"ENOSPC"});
    rename(from,to);
  });
}

test("failed final catalog replacement rolls back project name and incomplete copy", t => {
  const {projects,entry,area,file,run} = fixture(t);
  const before = fs.readFileSync(file), files = fs.readdirSync(area);
  const mock = failRename(t,path.join(area,"catalog.json"));
  assert.throws(()=>run("rename",{name:"新名称"}),{code:"ENOSPC"});
  assert.deepEqual(fs.readFileSync(file),before);
  assert.throws(()=>run("duplicate"),{code:"ENOSPC"});
  assert.deepEqual(fs.readdirSync(area),files);
  assert.equal(projects.catalog(entry).generation,0);
  mock.mock.restore();
  run("rename",{name:"新名称"});
  assert.equal(projects.catalog(entry).items[0].name,projects.read(entry).editor.name);
});

test("a process interrupted between model and catalog replacements restores the exact original", t => {
  const {projects,entry,area,file} = fixture(t);
  const before = fs.readFileSync(file);
  const interrupted = spawnSync(process.execPath,["--input-type=module","-e", `
    import fs from "node:fs";
    import {Projects} from "./host/projects.js";
    const projects = new Projects(process.argv[1]), entry=projects.session("test");
    const rename = fs.renameSync;
    fs.renameSync = (from,to) => {
      if(to.endsWith("catalog.json")) process.exit(73);
      rename(from,to);
    };
    projects.applyProject(entry,{action:"rename",project_id:entry.projectId,expected_generation:0,expected_revision:1,name:"interrupted"});
  `,projects.root],{cwd:path.join(import.meta.dirname,"..")});
  assert.equal(interrupted.status,73,interrupted.stderr?.toString());
  assert.equal(JSON.parse(fs.readFileSync(file)).editor.name,"interrupted");
  const reopened = new Projects(projects.root);
  reopened.recoverWrites();
  reopened.recoverWrites();
  assert.deepEqual(fs.readFileSync(file),before);
  assert.equal(fs.existsSync(path.join(area,"catalog.json")),false);
  assert.equal(reopened.catalog(entry).generation,0);
});

test("failed capability renewal keeps both the previous ticket and the previous credential", t => {
  const {projects,entry,area} = fixture(t);
  const ticket = path.join(area,"恢复项目.json"), meta = path.join(area,".aw-recovery.json");
  const read = () => [projects.registry, ticket, meta].map(f=>fs.readFileSync(f));
  const original = read(), code = JSON.parse(original[1])[entry.projectId];
  const renew = () => projects.bind(entry.sessionId,entry.projectId,code,digest("replacement"));
  const mock = failRename(t,projects.registry);
  assert.throws(renew,{code:"ENOSPC"});
  mock.mock.restore();
  assert.deepEqual(read(),original);
  projects.authorize("test",entry.projectId,"test");
  renew();
  projects.authorize("test",entry.projectId,"replacement");
  assert.throws(renew,{code:"PROJECT_ACCESS_DENIED"});
});

test("only a local duplicate may omit a binding left by a deleted node",t => {
  const {projects,entry,run} = fixture(t);
  run("create",{template_id:"udm_bsm1_example"});
  const model = projects.read(entry);
  const file = projects.file(entry,model.project_id);
  model.udm_workspace.bindings.removed = {};
  writeJson(file,model);
  assert.throws(()=>projects.import(entry,{model_id:model.project_id,expected_revision:model.revision,document:model}),{code:"INVALID_UDM"});
  run("duplicate");
  const copy = projects.read(entry);
  assert(!copy.udm_workspace.bindings.removed);
  assert(projects.read(entry,model.project_id).udm_workspace.bindings.removed);
  copy.udm_workspace.bindings.R1.hash = "invalid";
  writeJson(projects.file(entry,copy.project_id),copy);
  assert.throws(()=>run("duplicate"),{code:"INVALID_UDM"});
});

test("archive and restore require explicit confirmation, even with auto application",t => {
  const {projects,entry,args,run} = fixture(t);
  run("create",{template_id:"mixed_tank"});
  projects.setApplyMode(entry,"auto");
  for (const action of ["archive","restore"]) {
    const req = args(action,{target_id:entry.projectId});
    const proposal = projects.previewProject(entry,req,"chat");
    assert.equal(settle(projects,entry,proposal).next_action,"wait_for_user");
    assert.throws(()=>projects.autoApply(entry,proposal),{code:"APPROVAL_REQUIRED"});
    assert.throws(()=>projects.applyProject(entry,req),{code:"INVALID_MODE"});
    const apply = ()=>projects.decide(entry,proposal.proposal_id,"approve",proposal.digest);
    apply(); apply();
    assert.equal(projects.catalog(entry).generation,req.expected_generation+1);
  }
});

test("regrant and switching projects during approval cannot apply stale edits", async t => {
  const {projects,entry,args,run} = fixture(t);
  projects.enableFullAuto(entry,entry.projectId);
  const stale = projects.previewProject(entry,args("rename",{name:"bad"}),"chat");
  projects.setApplyMode(entry,"confirm");
  projects.enableFullAuto(entry,entry.projectId);
  assert.throws(()=>settle(projects,entry,stale),{code:"AUTHORIZATION_CHANGED"});
  const proposal = projects.previewProject(entry,args("rename",{name:"bad"}),"chat");
  const approval = Promise.withResolvers();
  const result = applyWithApproval({get:()=>({request:()=>approval.promise})},projects,entry,proposal.proposal_id,{},"aw_project");
  run("create",{template_id:"mixed_tank"});
  approval.resolve("allowed-once");
  await assert.rejects(result);
  assert.notEqual(projects.read(entry,entry.projectId).editor.name,"bad");
  assert.equal(projects.applyMode(entry),"confirm");
});

test("feedback configuration and controlled flows are reported before any import write", t => {
  const {projects,entry,area} = fixture(t);
  const document = templateDocument("mixed_tank");
  document.metadata.control = {controllers:[],sensors:[],actuators:[]};
  document.edges[0].data.flow_rule = "controlled";
  document.edges[0].data.actuator_id = "a";
  const before = fs.readdirSync(area);
  assert.throws(()=>projects.import(entry,{model_id:entry.projectId,expected_revision:1,document}),
    e=>e.code === "UNSUPPORTED_CONTROL" && e.context.fields.length === 2);
  assert.deepEqual(fs.readdirSync(area),before);
  assert.equal(projects.catalog(entry).generation,0);
});

function reactors(t, count) {
  const data = fixture(t);
  const {projects,entry,area,file} = data;
  writeJson(path.join(area,"catalog.json"),projects.catalog(entry));
  const model = projects.read(entry);
  model.editor = templateDocument("udm_series");
  const example = model.editor.nodes.find(n=>n.type==="udm");
  model.editor.nodes = Array.from({length:count},(_,i)=>({...example,id:"R"+(i+1)}));
  model.editor.edges = [];
  writeJson(file,model);
  const candidate = udmSeed(model,"R1");
  const base = {model_id:model.project_id,expected_revision:model.revision};
  for (const n of model.editor.nodes) projects.udm.save(entry,{...base,node_id:n.id,expected_draft_revision:0,candidate},"agent");
  return {...data, model, req:{...base,node_id:"R1",expected_draft_revision:1}};
}

test("one 70-reactor workbench read uses at most 75 directory and file reads",t => {
  const {projects,entry} = reactors(t,70);
  const file = t.mock.method(fs,"readFileSync");
  const dir = t.mock.method(fs,"readdirSync");
  const state = projects.state(entry);
  const count = file.mock.callCount()+dir.mock.callCount();
  file.mock.restore();
  dir.mock.restore();
  assert.equal(state.udm_editors.filter(d=>d.draft?.revision === 1).length,70);
  t.diagnostic("synchronous reads = "+count);
  assert(count <= 75);
});

for (const action of ["cancel","switch","close"]) test("late UDM reply cannot save after "+action,async t => {
  const {projects,entry,model,req,run} = reactors(t,2);
  const file = projects.udm.file(entry,model,"R1");
  const original = fs.readFileSync(file);
  projects.runtime = ()=>({python:process.execPath});
  const cancel = new AbortController();
  const result = projects.udm.preview(entry,req,cancel.signal);
  assert.equal(projects.udm.children.size,1);
  const rejected = assert.rejects(result, e=>["CANCELLED","AUTHORIZATION_CHANGED","HOST_STOPPING"].includes(e.code));
  if (action === "close") await projects.close();
  else if (action === "switch") run("create",{template_id:"mixed_tank"});
  else cancel.abort();
  await rejected;
  await projects.close();
  assert.equal(projects.udm.children.size,0);
  assert.deepEqual(fs.readFileSync(file),original);
});
