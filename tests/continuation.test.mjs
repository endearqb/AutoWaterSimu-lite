import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Projects } from "../host/projects.js";
import { graphCapacity } from "../host/capacity.js";
import { checkLink } from "../host/continuation-check.js";
import { Runs } from "../host/runs.js";
import { buildJob } from "../host/build-job.js";
import { templateDocument } from "../host/templates.js";
import { editTopology } from "../host/topology.js";
import { importDocument } from "../shared/document.js";

const now="2026-12-16T10:00:00Z";
const input = {name:"week.csv", text:"t,Q,C\n0,24,3\n1,48,5\n2,72,7\n3,96,4\n4,72,3\n5,96,6\n6,96,9\n",
  mapping:[{key:"time",column:"t",unit:"h"},{key:"flow",column:"Q",unit:"m³/d"},{key:"COD",column:"C",unit:"mg/L"}]};
const cut=(start_index,end_index)=>({kind:"slice_forcing",id:"n_in",start_index,end_index});
const compile=model=>buildJob(model,{id:randomUUID(),now,owner:"one",seconds:600}).job;
function pair(dynamic=true) {
  const model=importDocument(templateDocument("mixed_tank"),"one",now);
  editTopology(model,[{kind:"set_run_settings",id:"project",settings:{hours:2,steps_per_hour:1}},
    ...(dynamic ? [{kind:"import_forcing",id:"n_in",file:input},{kind:"set_flow_rule",id:"e_in_tank",rule:"inlet"},
      {kind:"set_flow_rule",id:"e_tank_out",rule:"balance"},cut(0,2)] : [])]);
  const job=compile(model);
  const node_data=Object.fromEntries(job.payload.nodes.map(n=>[n.node_id,{COD:[0,1e-19,-1e-20],volume:Array(3).fill(n.initial_volume)}]));
  const source={model,job,artifact:{checksum:"hash"},record:{run_id:job.request_id,model_id:model.project_id,source_revision:model.revision,engine:"numpy"},
    series:{timestamps:[0,1,2],node_data}};
  const child=structuredClone(model);
  child.revision++;
  if (dynamic) editTopology(child,[cut(2,4)]);
  const runs=new Runs({}, {current:()=>child,catalog:()=>({generation:7})});
  runs.query=(_entry,op,args)=>{assert.equal(args.run_id,job.request_id);return checkLink(source,child,args.payload,args);};
  const check=(changes={})=>runs.checkContinuation({sessionId:"one"},{
    model_id:model.project_id,expected_revision:child.revision,expected_generation:7,parent_run_id:job.request_id,...changes});
  return {check,child,source,runs};
}

test("不能将输运重放失败或缺失的父段作为通过的同工况对照",async ()=>{
  const {source,check}=pair();
  source.job.metadata={...source.job.metadata,transport_audit:1};
  for (const [replay,code] of [[undefined,"PARENT_AUDIT_MISSING"],[{passed:false},"PARENT_AUDIT_FAILED"]]) {
    source.replay=replay;
    const r=await check();
    assert.equal(r.compatible,false);
    assert.equal(r.status,"mismatch");
    assert.equal(r.issues[0].code,code);
    assert.ok(r.continuation);
  }
  source.replay={passed:true};
  assert.equal((await check()).compatible,true);
});

test("切片复用原表并冻结闭区间索引与绝对时刻，衔接检查不动模型、父记录或待确认运行",async ()=>{
  const {check,child,source,runs}=pair();
  assert.equal(child.editor.nodes.find(n=>n.id==="n_in").forcing.times_h.length,7);
  const payload=compile(child).payload, s=payload.hydraulics.inlets[0].forcing;
  assert.deepEqual(s.times_h,[0,1,2]);
  assert.deepEqual(s.values,[[3,7],[4,4],[3,3]]);
  assert.equal(payload.nodes.find(n=>n.is_inlet).initial_concentrations.COD,7);
  assert.deepEqual(s.source.slice,{start_index:2,end_index:4,start_h:2,end_h:4,total_points:7});
  const previous={review:{run_id:"untouched"}};
  runs.intents.set("one",previous);
  const before=structuredClone({source,child});
  const r=await check();
  assert.equal(r.compatible,true,JSON.stringify(r));
  assert.equal(r.parent.index,2);
  assert.equal(r.parent.time_h,2);
  assert.equal(r.inlets[0].absolute_h,2);
  assert.equal(r.roundoff.count,1);
  assert.equal(r.roundoff.min,-1e-20);
  assert.deepEqual({source,child},before);
  assert.equal(runs.intents.get("one"),previous);
  for (const [start,end] of [[-1,2],[3,3],[4,3],[2,7],[1.5,4]])
    assert.throws(()=>editTopology(structuredClone(child),[cut(start,end)]));
  await assert.rejects(()=>check({expected_generation:6}),{code:"PROJECT_CHANGED"});
  await assert.rejects(()=>check({parent_index:5}),{code:"INVALID_SAVE_POINT"});
});

test("错位一行、换文件、换列、动态边界缺失与来源不明均不能宣称整跑等价",async ()=>{
  for (const [code,change] of [
    ["INLET_TIME_MISMATCH",c=>editTopology(c,[cut(3,5)])],
    ["INLET_SOURCE_CHANGED",(_,s)=>s.source.sha256="d".repeat(64)],
    ["INLET_MAPPING_CHANGED",(_,s)=>s.source.mapping.at(-1).column="wrong"],
    ["INLET_DATA_CHANGED",(_,s)=>s.values[3][1]=42],
    ["INLET_SOURCE_UNVERIFIED",(_,s)=>{delete s.window;s.source.sha256="e".repeat(64);}],
    ["INLET_MODE_CHANGED",c=>editTopology(c,[{kind:"clear_forcing",id:"n_in"}])],
  ]) {
    const {child,check}=pair();
    change(child,child.editor.nodes.find(n=>n.id==="n_in").forcing);
    const v=await check();
    assert.equal(v.compatible,false);
    assert.ok(v.issues.some(i=>i.code===code && i.hint),JSON.stringify(v));
  }
  const {child,check}=pair();
  child.editor.nodes.find(n=>n.id==="n_in").forcing.values[2][1]=33;
  const issue=(await check()).issues.find(i=>i.code==="INLET_VALUE_MISMATCH");
  assert.deepEqual([issue.column,issue.parent,issue.child,issue.unit,issue.time_h],["COD",7,33,"mg/L",2]);
});

test("在已经切片的项目上按绝对时间定位非等间隔原表样本，未命中返回相邻点，不暴露全表",async ()=>{
  const {child}=pair();
  const original=child.editor.nodes.find(n=>n.id==="n_in").forcing;
  original.times_h=[0,.25,2,2.25,4,4.1,7];
  const before=structuredClone(child);
  const query=h=>Projects.prototype.summary(child,"n_in",h).nodes[0].forcing;
  const exact=query(7);
  assert.equal(exact.source.slice.end_index,4);
  assert.deepEqual(exact.lookup,{requested_h:7,index:6,time_h:7,total_points:7,original_end_h:7});
  assert.deepEqual(query(5).lookup,{requested_h:5,index:null,total_points:7,original_end_h:7,
    before:{index:5,time_h:4.1},after:{index:6,time_h:7}});
  assert.equal(query(7.01).lookup.after,null);
  assert.equal(query(0).lookup.index,0);
  assert.equal(query(.3).lookup.index,null);
  assert(!JSON.stringify(exact).includes("values"));
  assert.throws(()=>Projects.prototype.summary(child,"n_tank",1),{code:"INVALID_FORCING"});
  assert.throws(()=>query(-1),{code:"INVALID_INPUT"});
  assert.deepEqual(child,before);
  const capacity=graphCapacity(child);
  assert.equal(capacity.settings.hours,2);
  assert.equal(capacity.settings.steps_per_hour,1);
  assert.ok(capacity.settings.tolerance>0);
  assert.equal(graphCapacity(child,{hours:1}).settings.hours,1);
});

test("子段运行时长与所选切片不符须先提醒，不妨碍单独缩短工况",async ()=>{
  const {child,check}=pair();
  editTopology(child,[{kind:"set_run_settings",id:"project",settings:{hours:1}}]);
  assert.equal(compile(child).payload.parameters.hours,1);
  const r=await check();
  assert.equal(r.compatible,false);
  const mismatch=r.issues.find(v=>v.code==="INLET_DURATION_MISMATCH");
  assert.deepEqual([mismatch.node_id,mismatch.slice_h,mismatch.run_h],["n_in",2,1]);
  editTopology(child,[cut(2,3)]);
  assert.equal((await check()).compatible,true);
});

test("小数小时切片不因时间相减的舍入误差少一行，仍拒绝真正超出覆盖",async ()=>{
  const {child}=pair();
  const raw=child.editor.nodes.find(n=>n.id==="n_in").forcing;
  raw.times_h=[0,.1,.2,.3,.4,.5,.6];
  editTopology(child,[cut(1,3),{kind:"set_run_settings",id:"project",settings:{hours:.2,steps_per_hour:10}}]);
  const s=compile(child).payload.hydraulics.inlets[0].forcing;
  assert.equal(s.times_h.at(-1),.2);
  assert.equal(s.source.slice.end_h,.3);
  editTopology(child,[cut(1,2)]);
  assert.throws(()=>compile(child),{code:"FORCING_COVERAGE"});
});

test("检查中点继承、布局、求解设置、常数进水与真实容积，保留严格续算和播种的区别",async ()=>{
  const {source,child,check}=pair(false);
  child.editor.nodes.reverse();
  child.editor.nodes[0].position.x+=7;
  const ok=await check({parent_index:1});
  assert.equal(ok.compatible,true);
  assert.equal(ok.roundoff.count,0);
  assert.equal(ok.parent.is_last,false);
  assert.equal(ok.revision_change,"layout");
  child.editor.metadata.calculationParameters.tolerance=1e-8;
  child.editor.metadata.calculationParameters.steps_per_hour=2;
  child.editor.nodes.find(n=>n.type==="input").data.COD=17;
  source.series.node_data.n_tank.volume[2]*=1.2;
  const mismatch=await check();
  assert.equal(mismatch.compatible,false);
  assert.deepEqual(mismatch.issues.filter(i=>i.code==="SOLVER_CHANGED").map(i=>i.field).sort(),["steps_per_hour","tolerance"]);
  assert.ok(mismatch.issues.some(i=>i.code==="INLET_VALUE_MISMATCH"));
  assert.ok(mismatch.issues.some(i=>i.code==="FIXED_VOLUME_MISMATCH"));
  child.editor.nodes.find(n=>n.type==="tank").data.volume*=2;
  assert.ok((await check()).issues.some(i=>i.code==="PARENT_MODEL_CHANGED"));
  const seed=await check({parent_mode:"seed"});
  assert.equal(seed.compatible,false);
  assert.equal(seed.status,"seed_only");
  assert.equal(seed.continuation.seeded_nodes,1);
  await assert.rejects(()=>check({parent_mode:"seed",control_start:"inherit"}),{code:"INVALID_PARENT"});
});
