import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { Projects, digest, writeJson } from "../host/projects.js";
import { locations } from "../host/bootstrap.js";
import { templateDocument } from "../host/templates.js";
import { udmSeed } from "../host/udm.js";
import { registerProjectTools } from "../host/project-tool.js";
import { registerRoutes } from "../host/routes.js";
import { backupOwner } from "../host/backup.js";
import { createBackup, inspectBackup } from "../host/backup-data.js";
import { backupLimit, decodeBackup, encodeBackup, entryLimit, inputFile, manifestName, Members, MiB } from "../host/backup-format.js";

const owner = {principal:{kind:"owner"},signal:new AbortController().signal};
const json = x=>Buffer.from(JSON.stringify(x));
const legacy = entries=>json({schema_version:"aw_project_backup.v1",
  files:Object.fromEntries(Object.entries(entries).map(([n,b])=>[n,b.toString("base64")]))});
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"aw-backup-"));
  const projects = new Projects(locations({DSH_HOME:tmp}).root);
  const entry = projects.createWorkspace("private-session",digest("private-grant"));
  const area = projects.area(entry);
  const args = () => {
    const model = projects.read(entry);
    return {model_id:model.project_id,expected_revision:model.revision,expected_generation:projects.catalog(entry).generation};
  };
  const snapshot = () => [projects.catalog(entry),projects.read(entry),fs.readdirSync(area).sort(),projects.entries()];
  const svc = projects.backups;
  const preview = upload => svc.preview(entry,args(),{upload});
  t.after(async()=>{
    await projects.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  return {tmp,projects,entry,area,args,snapshot,svc,preview};
}

test("single-project CLI produces ZIP and JSON, strips access files and draft approvals, and never overwrites",async t=>{
  const {tmp,projects,entry,args} = fixture(t);
  projects.import(entry,{...args(),document:templateDocument("udm_single")});
  const model = projects.read(entry);
  const reactor = model.editor.nodes.find(n=>n.type==="udm");
  reactor.position.x += 24;
  projects.commit(entry,model,[],true);
  const d = projects.udm.save(entry,{...args(),node_id:reactor.id,expected_draft_revision:0,candidate:udmSeed(model,reactor.id)},"agent");
  const folder = path.dirname(projects.file(entry,model.project_id));
  writeJson(projects.udm.file(entry,model,reactor.id),{...d,review:{digest:"private-approval",host:"private-epoch"}});
  for (const name of ["恢复项目.json","bindings.json",".aw-writer","stderr.log","catalog.json"])
    fs.writeFileSync(path.join(folder,name),"private-file");
  const original = fs.readFileSync(projects.file(entry,model.project_id));
  for (const ext of ["zip","json"]) {
    const file = path.join(tmp,"单个项目."+ext);
    const command = ()=>spawnSync(process.execPath,["scripts/project-backup.mjs",folder,file],{encoding:"utf8"});
    const result = command();
    assert.equal(result.status,0,result.stderr);
    const bytes = fs.readFileSync(file);
    const {files,manifest} = await decodeBackup(bytes);
    assert.equal(manifest.project_id,model.project_id);
    assert.equal(files.size,2);
    for (const raw of files.values()) {
      assert(!raw.includes("private-"));
      assert(!raw.includes(entry.capabilityHash));
    }
    const copy = await inspectBackup(bytes,"another");
    const draft = JSON.parse(copy.files.get("udm-draft.json"));
    assert.equal(draft.review,null);
    assert.equal(draft.owner,"another");
    assert.deepEqual(draft.candidate,d.candidate);
    assert.deepEqual(JSON.parse(copy.files.get("model.json")).editor,model.editor);
    assert.equal(command().status,1);
    assert.deepEqual(fs.readFileSync(file),bytes);
  }
  assert.deepEqual(fs.readFileSync(projects.file(entry,model.project_id)),original);
});

for (const version of ["0.3.0","0.3.1","0.4.0"]) test("Restore Lite "+version+" backups and reject unknown versions",async t=>{
  const {area,entry,projects,svc,preview} = fixture(t);
  const original = projects.read(entry);
  const envelope = JSON.parse(createBackup(area,"json").bytes);
  const manifest = JSON.parse(Buffer.from(envelope.files[manifestName],"base64"));
  function archive(plugin_version) {
    envelope.files[manifestName] = json({...manifest,plugin_version}).toString("base64");
    return json(envelope);
  }
  await assert.rejects(preview(archive("0.4.1")),{code:"INVALID_BACKUP"});
  const upload = archive(version);
  const proposal = await preview(upload);
  assert.equal(proposal.preview.backup.source,"Lite "+version);
  const result = await svc.confirm(entry,proposal,owner,upload);
  assert.notEqual(result.active_project_id,original.project_id);
  assert.deepEqual(projects.read(entry).editor,original.editor);
});

test("browser restore is owner-only, reversible before confirmation, bound to the exact file, and idempotent",async t=>{
  const {entry,projects,args,svc,preview,snapshot} = fixture(t);
  projects.setApplyMode(entry,"auto");
  const before = snapshot();
  const upload = Buffer.from(await svc.export(entry,args()));
  const first = await preview(Readable.from([upload.subarray(0,20),upload.subarray(20)]));
  assert.deepEqual(snapshot(),before);
  assert.throws(()=>projects.autoApply(entry,first),{code:"APPROVAL_REQUIRED"});
  assert.throws(()=>projects.decide(entry,first.proposal_id,"approve",first.digest),{code:"OWNER_REQUIRED"});
  assert.throws(()=>backupOwner({principal:{kind:"owner"},signal:AbortSignal.abort()}),{code:"OWNER_REQUIRED"});
  await assert.rejects(svc.confirm(entry,first,{principal:{kind:"remote"}},upload),{code:"OWNER_REQUIRED"});
  await assert.rejects(svc.confirm(entry,first,owner,Buffer.concat([upload,Buffer.of(0)])),{code:"BACKUP_CHANGED"});
  projects.decide(entry,first.proposal_id,"reject",first.digest);
  await assert.rejects(svc.confirm(entry,first,owner,upload));
  assert.deepEqual(snapshot(),before);
  const second = await preview(upload);
  const installed = await svc.confirm(entry,second,owner,upload);
  assert.equal(installed.status,"applied");
  assert.equal((await svc.confirm(entry,second,owner,upload)).active_project_id,installed.active_project_id);
  assert.equal(projects.catalog(entry).items.length,2);
  assert.notEqual(projects.read(entry).project_id,entry.projectId);
  assert.deepEqual(projects.read(entry,entry.projectId),before[1]);
});

test("aw_project restore_file only reads an explicit owner path, never auto-applies or follows a replacement",async t=>{
  const {tmp,projects,entry,svc,args,snapshot} = fixture(t);
  const file = path.join(tmp,"项目 [1].zip");
  const bytes = await svc.export(entry,args());
  fs.writeFileSync(file,bytes);
  projects.setApplyMode(entry,"auto");
  const before = snapshot();
  const message = {source:{kind:"user"},content:[{type:"text",text:"请恢复 "+file+".bak"}]};
  const events = [{type:"turn/start"},{type:"user/message",data:message}];
  const session = {isOwnSeq:()=>true,readEvents:async()=>events};
  const ctx = {tools:{register(){}},agents:{turnBoundaryOf:()=>({openTurnStartSeq:0})}};
  const [tool] = registerProjectTools(ctx,projects,{schema:{type:"object",additionalProperties:true}});
  const invoke = request=>tool.execute(request,{agent:{id:entry.sessionId,session},signal:owner.signal});
  const command = {action:"restore_file",file_path:file,project_id:entry.projectId,expected_revision:args().expected_revision,
    expected_generation:args().expected_generation};
  await assert.rejects(invoke(command),{code:"EXPLICIT_FILE_REQUIRED"});
  message.content[0].text = "请恢复「"+file+"」";
  message.source.principal = {kind:"remote"};
  await assert.rejects(invoke(command),{code:"OWNER_REQUIRED"});
  message.source.principal = owner.principal;
  const p = await invoke(command);
  assert.equal(p.next_action,"wait_for_user");
  assert.equal(p.source,"chat");
  assert.equal(p.confirmation_button,"确认恢复副本");
  assert(!JSON.stringify(p).includes(tmp));
  await assert.rejects(invoke({action:"apply",proposal_id:p.proposal_id}),{code:"OWNER_REQUIRED"});
  fs.renameSync(file,file+".old");
  fs.writeFileSync(file,bytes);
  await assert.rejects(svc.confirm(entry,p,owner),{code:"BACKUP_CHANGED"});
  assert.deepEqual(snapshot(),before);
  const next = await invoke(command);
  assert.equal((await svc.confirm(entry,next,owner)).status,"applied");
  assert.notEqual(projects.read(entry).project_id,entry.projectId);
});

test("stale authority, cancellation, and catalog write failure never install or switch a project",async t=>{
  const {entry,projects,args,svc,preview,snapshot,area} = fixture(t);
  const bytes = await svc.export(entry,args());
  const before = snapshot();
  const pending = await preview(bytes);
  projects.revoke(entry);
  await assert.rejects(svc.confirm(entry,pending,owner,bytes));
  await assert.rejects(svc.preview(entry,args(),{upload:bytes,checkTurn:()=>projects.revoke(entry)}),{code:"AUTHORIZATION_CHANGED"});
  const cancel = new AbortController();
  const work = svc.preview(entry,args(),{upload:bytes,signal:cancel.signal});
  await assert.rejects(preview(bytes),{code:"BACKUP_BUSY"});
  cancel.abort();
  await assert.rejects(work);
  assert.deepEqual(snapshot(),before);
  const p = await preview(bytes);
  const rename = fs.renameSync;
  t.mock.method(fs,"renameSync",(from,to)=>{
    if (to === path.join(area,"catalog.json")) throw Object.assign(Error("disk full"),{code:"ENOSPC"});
    return rename(from,to);
  });
  await assert.rejects(svc.confirm(entry,p,owner,bytes),{code:"RESTORE_WRITE_FAILED"});
  assert.deepEqual(snapshot(),before);
  assert.equal(p.status,"pending");
});

test("losing the grant during the last staged write discards the entire copy",async t=>{
  const {entry,projects,args,snapshot,svc,preview} = fixture(t);
  const before = snapshot();
  const bytes = await svc.export(entry,args());
  const proposal = await preview(bytes);
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises,"writeFile",async (...params)=>{
    await write(...params);
    if (params[0].includes(".restore-")) projects.revoke(entry);
  });
  await assert.rejects(svc.confirm(entry,proposal,owner,bytes),{code:"AUTHORIZATION_CHANGED"});
  assert.deepEqual(snapshot(),before);
});

test("ZIP and JSON enforce byte budgets, unique paths, no links, no traversal, and exact manifest digests",async t=>{
  const {tmp,area,entry,svc,args,snapshot,preview} = fixture(t);
  const before = snapshot();
  const bad = {code:"INVALID_BACKUP"}, large = {code:"BACKUP_TOO_LARGE"};
  const bytes = Buffer.from(await svc.export(entry,args()));
  const central = bytes.indexOf(Buffer.from("504b0102","hex"));
  const link = Buffer.from(bytes);
  link.writeUInt32LE(0o120777*65536,central+38);
  await assert.rejects(decodeBackup(link),bad);
  const changed = Buffer.from(bytes);
  changed[30] ^= 1;
  await assert.rejects(decodeBackup(changed),bad);
  const forged = Buffer.from(bytes);
  forged.writeUInt32LE(9*MiB,central+24);
  await assert.rejects(decodeBackup(forged),large);
  const file = path.join(tmp,"file.zip");
  fs.writeFileSync(file,bytes);
  assert.throws(()=>inputFile("relative.zip"),bad);
  if (process.platform !== "win32") {
    fs.symlinkSync(file,file+".zip");
    assert.throws(()=>inputFile(file+".zip"),bad);
    fs.symlinkSync(file,path.join(area,"udm-draft.json"));
    assert.throws(()=>createBackup(area),bad);
    fs.unlinkSync(path.join(area,"udm-draft.json"));
  }
  const raw = createBackup(area,"json").bytes;
  const env = JSON.parse(raw);
  env.files["model.json"] = json({}).toString("base64");
  await assert.rejects(preview(json(env)),/SHA-256/);
  for (const name of ["../model.json","/model.json","C:\\model.json","恢复项目.json","a/model.json","runs/../../x","stderr.log"])
    await assert.rejects(decodeBackup(legacy({[name]:bytes})),bad);
  await assert.rejects(decodeBackup(Buffer.from('{"schema_version":"aw_project_backup.v1","files":{"model.json":"YQ==","model.json":"eA=="}}')),/重复/);
  await assert.rejects(decodeBackup({length:backupLimit+1}),large);
  const stream = Readable.from([]);
  stream.headers = {"content-length":String(backupLimit+1)};
  await assert.rejects(preview(stream),large);
  const members = new Members();
  members.set("model.json",Buffer.of(1));
  assert.throws(()=>members.set("model.json",Buffer.of(2)),bad);
  members.bytes = backupLimit;
  assert.throws(()=>members.check("udm-draft.json",1),large);
  const many = new Members();
  for(let i=0;i<entryLimit;i++) many.set("scenarios/"+randomUUID()+"/job.json",Buffer.of(1));
  assert.throws(()=>many.set("model.json",Buffer.of(1)),large);
  assert.deepEqual(snapshot(),before);
});

test("authenticated uploads have separate budgets from model import and never accept a browser-supplied path",async t=>{
  const {entry,projects,args,snapshot} = fixture(t);
  const routes = new Map();
  const ctx = {effect:work=>work(),webServer:{register:r=>routes.set(r.path.split("/").pop(),r.handler)}};
  registerRoutes(ctx,projects,{shutdown:new AbortController()},{});
  const before = snapshot();
  const header = {session_id:entry.sessionId,project_id:entry.projectId,...args()};
  async function send(route,data,fields=header,peer=owner) {
    const req = Readable.from([data]);
    req.method = "POST";
    req.headers = {"x-aw-capability":"private-grant","content-length":String(data.length),
      "content-type":route === "import" ? "application/json" : "application/octet-stream",
      "x-aw-backup":encodeURIComponent(JSON.stringify(fields))};
    const res = Object.assign(new EventEmitter(),{writeHead(status){this.status=status;},end(body){this.body=JSON.parse(body);}});
    await routes.get(route)(req,res,peer);
    return res;
  }
  const model = projects.read(entry);
  model.editor.ui_state = {notes:"x".repeat(4*MiB)};
  const large = legacy({"model.json":json(model)});
  assert.equal((await send("import",json({...header,document:model}))).status,413);
  assert.equal((await send("backup-preview",large,{...header,file_path:"/tmp/file.zip"})).status,400);
  assert.equal((await send("backup-preview",large,header,{principal:{kind:"remote"},signal:owner.signal})).status,403);
  const res = await send("backup-preview",large);
  assert.equal(res.status,200,JSON.stringify(res.body).slice(0,200));
  assert.equal(res.body.review.project_action,"restore_file");
  assert.deepEqual(snapshot(),before);
});

test("a valid archive digest cannot authorize closed-loop data, foreign drafts, or unsupported versions",async t=>{
  const {projects,entry,args,preview,snapshot} = fixture(t);
  projects.import(entry,{...args(),document:templateDocument("udm_bsm1_example")});
  const before = snapshot();
  const model = projects.read(entry);
  await assert.rejects(preview(json(model)),/导入副本/);
  for (const change of [
    m=>m.editor.edges[0].data.flow_rule="controlled",
    m=>m.editor.metadata.extra={controllers:[]},
    m=>m.editor.metadata.component_schema.component_schema_id="unsupported.v2",
    m=>m.editor.metadata.calculationParameters.unknown=true,
    m=>m.editor.metadata.calculationParameters.sensors=[],
    m=>m.editor.ui_state={recovery_code:"secret"},
    m=>m.udm_workspace.versions[0].hash="forged",
    m=>m.udm_workspace.schema_version="aw_udm_workspace.v2",
    m=>m.model_family="hybrid",
    m=>m.schema_version="aw_project.v2",
    m=>m.project_id="another",
    m=>m.unsupported={},
  ]) {
    const copy = structuredClone(model);
    change(copy);
    const files = new Members().set("model.json",json(copy));
    await assert.rejects(preview(encodeBackup(files,model.project_id,"zip")));
    assert.deepEqual(snapshot(),before);
  }
  const draft = {node_id:"R1",owner:"wrong",project_id:model.project_id};
  const files = new Members().set("model.json",json(model)).set("udm-draft.json",json(draft));
  await assert.rejects(preview(encodeBackup(files,model.project_id,"json")),/udm-draft/);
  const external = await preview(legacy({"model.json":json(model)}));
  assert.match(external.preview.backup.source,/无 Lite 清单/);
  assert.deepEqual(snapshot(),before);
});
