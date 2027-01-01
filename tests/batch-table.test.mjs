import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { templateDocument } from "../host/templates.js";
import { templateBindings, udmSeed, appliedCandidate } from "../host/udm.js";
import { validateBatch, expandTable, applyRow } from "../host/batch-table.js";
import { buildJob } from "../host/build-job.js";

function model() {
  const m = { model_family:"udm", project_id:"example", revision:1, editor:templateDocument("udm_series") };
  m.udm_workspace = templateBindings(["R1","R2"].map((id,i) => {
    const c = udmSeed(m,id);
    c.parameters[0].override = 0.2+i;
    return [id,c];
  }));
  return m;
}
const initials = {id:"feed",kind:"initial",object_ids:["R1","R2"],component:"A",unit:"mg/L"};
const param = {id:"k",kind:"udm_parameter",object_ids:["R1","R2"],parameter:"k",unit:"1/h"};
const plan = {columns:[initials,param],rows:[{case_id:"A",values:[10,"BASE"]},{case_id:"B",values:[12,"DEFAULT"]}],
  input_checks:{feed:{sum:22,weighted_sum:34}}};
const request = {action:"run",project_id:"example",expected_revision:1,expected_generation:1,request_id:randomUUID(),plan};
const invalid = {code:"INVALID_INPUT"};

test("五动作分支封闭，预检、来源重算、撤单与补查严格区分", () => {
  const sim_batch_id=randomUUID(), plan_sha256="a".repeat(64);
  const {project_id,request_id}=request;
  const run = {project_id,request_id,action:"run",sim_batch_id,plan_sha256};
  const state = {action:"results",project_id,sim_batch_id,view:"state",node_ids:["R1"],components:["A"]};
  const status = {action:"status",project_id,sim_batch_id};
  for(const args of [request,run,state,status,{...request,action:"prepare"},
    {...run,action:"cancel",target:"review"},{...status,detail:"cases",labels:{branch:"one"}}])
    validateBatch(args);
  for(const args of [{...run,plan},{...request,owner:"x"},{...request,batch_id:sim_batch_id},{...request,request_id:"r"},
    {...request,action:"retry"},{...status,wait_ms:1000},{...status,request_id},{...status,detail:"bad"},
    {...run,action:"cancel",target:"execution"},{...status,action:"cancel",target:"review",request_id},
    {...state,index:0,time_h:0},{...state,metric_ids:["abc"]},{...state,view:"query"},
    {...request,source_sim_batch_id:sim_batch_id},{...request,plan:{...plan,extra:true}},
    {...request,plan:{...plan,columns:[{...initials,path:"file"}]}}])
    assert.throws(()=>validateBatch(args),invalid);
});

test("录入核对按逻辑列而非展开数，原始值误抄和互换都被拦截", () => {
  const m=model(),table=expandTable(m,plan);
  assert.equal(table.targets.length,4);
  assert.deepEqual(table.column_summary.feed,{min:10,max:12,sum:22,weighted_sum:34,base_count:0,default_count:0});
  assert.equal(table.column_summary.k.default_count,1);
  for(const values of [[10,13],[12,10]]){
    const wrong=structuredClone(plan);
    wrong.rows.forEach((r,i)=>r.values[0]=values[i]);
    assert.throws(()=>expandTable(m,wrong),e=>e.code==="INPUT_CHECK_MISMATCH" && e.context.column_id==="feed");
  }
  const fractional=structuredClone(plan);
  fractional.rows[0].values=[0.1,"BASE"];fractional.rows[1].values=[0.2,1];
  fractional.input_checks.feed={sum:0.3,weighted_sum:0.5};
  assert.equal(expandTable(m,fractional).column_summary.k.weighted_sum,2);
});

test("同定义显式集合与 BASE、DEFAULT 逐池独立，换序、重复值和未选池", () => {
  const m=model(),original=structuredClone(m);
  const table=expandTable(m,plan);
  const read = x => ["R1","R2"].map(id=>appliedCandidate(x,id).parameters[0].override);
  const second=applyRow(m,table,plan.rows[1]);
  assert.deepEqual(read(second),[null,null]);
  assert.deepEqual(read(applyRow(m,table,plan.rows[0])),[0.2,1.2]);
  const single={columns:[{...param,object_ids:["R2"]},initials],rows:[{case_id:"A",values:[0,"BASE"]}]};
  const only=applyRow(m,expandTable(m,single),single.rows[0]);
  assert.deepEqual(read(only),[0.2,0]);
  assert.deepEqual(only.editor,m.editor);
  assert.deepEqual(m,original);
  const repeat=structuredClone(plan);
  delete repeat.input_checks;
  repeat.rows[1].values=repeat.rows[0].values;
  expandTable(m,repeat);
  const different=structuredClone(m);
  const b=different.udm_workspace.bindings.R2;
  const def=structuredClone(different.udm_workspace.versions[0]);
  b.version=def.version=2; different.udm_workspace.versions.push(def);
  assert.throws(()=>expandTable(different,plan),invalid);
});

test("拒绝目标相交、伪数字、漏值、非法单位、禁用字段、时序覆盖", () => {
  const m=model();
  for(const c of [{...initials,object_ids:["R1","R1"]},{...initials,object_id:"R1"},
    {...initials,component:"unknown"},{...param,unit:"1/d"},{...param,object_ids:["feed"]},
    {...param,object_ids:["X"]},{...initials,parameter:"k"}])
    assert.throws(()=>expandTable(m,{columns:[c],rows:[{case_id:"x",values:[1]}]}));
  const columns=[initials,{...initials,id:"c",object_ids:["R2"]}];
  assert.throws(()=>expandTable(m,{...plan,columns}),invalid);
  assert.throws(()=>expandTable(m,{...plan,rows:[plan.rows[0],plan.rows[0]]}),invalid);
  for(const values of [[null,0],["1",0],[Infinity,0],[1],[1,2,3],["DEFAULT",0],[0,"lsoda"]])
    assert.throws(()=>expandTable(m,{columns:plan.columns,rows:[{case_id:"a",values}]}),invalid);

  const forced=structuredClone(m);
  forced.editor.nodes.find(n=>n.id==="feed").forcing={};
  assert.throws(()=>expandTable(forced,{...plan,columns:[{...initials,object_ids:["feed"]},param]}),invalid);
});

test("容积、固定流量、变换、求解设置统一编译，禁用非固定流量", () => {
  const m=model(),[e]=m.editor.edges;
  const changes=[
    {kind:"volume",object_id:"R1",unit:"m³"},
    {kind:"flow_rate",object_ids:m.editor.edges.map(x=>x.id),unit:"m³/h"},
    {kind:"edge_transform",object_id:e.id,field:"b",component:"A",unit:"mg/L"},
    {kind:"setting",object_id:"project",field:"hours",unit:"h"},
    {kind:"setting",object_id:"project",field:"solver_method",unit:"1"},
  ].map((c,i)=>({...c,id:"x"+i}));
  const row={case_id:"x",values:[6,2,"BASE",1,"bdf_sparse"]};
  const apply=(src,columns,values)=>applyRow(src,expandTable(src,{columns,rows:[{...row,values}]}),{...row,values});
  const updated=apply(m,changes,row.values);
  assert.deepEqual(updated,apply(m,changes.toReversed(),row.values.toReversed()));
  const {job}=buildJob(updated,{id:randomUUID(),now:new Date().toISOString(),owner:"user",seconds:60});
  assert.equal(job.payload.parameters.hours,1);
  assert.equal(job.payload.nodes.find(n=>n.node_id==="R1").initial_volume,6);
  for(const rule of ["inlet","balance","controlled","delay"]){
    e.data.flow_rule=rule;
    assert.throws(()=>apply(m,changes,row.values));
  }
});

test("64/65 行、32/33 列、512/513 写入位置与 UTF-8 字节容量",()=>{
  const m=model();
  const nodes=Array.from({length:128},(_,i)=>({...structuredClone(m.editor.nodes[1]),id:"n"+i}));
  m.editor.nodes=nodes;
  const columns=Array.from({length:32},(_,i)=>{
    const object_ids=nodes.slice(16*(i%8),16*(i%8+1)).map(n=>n.id);
    return i<24?{...initials,id:"c"+i,component:["A","B","C"][Math.floor(i/8)],object_ids}:
      {kind:"volume",id:"c"+i,unit:"m³",object_ids};
  });
  const rows=Array.from({length:64},(_,i)=>({case_id:"r"+i,values:columns.map(()=>1)}));
  assert.equal(expandTable(m,{columns,rows}).targets.length,512);
  for(const p of [{columns,rows:[...rows,{...rows[0],case_id:"more"}]},{columns:[...columns,param],rows}])
    assert.throws(()=>validateBatch({...request,plan:p}),invalid);
  columns[0].object_ids.push("extra");
  assert.throws(()=>expandTable(m,{columns,rows}),e=>e.context?.actual===513);
  assert.throws(()=>validateBatch({...request,plan:{...plan,name:"汉".repeat(90000)}}),e=>e.context?.limit===262144);
});
