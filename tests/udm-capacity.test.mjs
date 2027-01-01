import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {fixture} from "./batch-host.mjs";
import validators from "../lib/contracts.cjs";
import {editTopology} from "../host/topology.js";
import {templateBindings} from "../host/udm.js";
import {writeJson} from "../host/projects.js";
import {createBackup} from "../host/backup-data.js";

// Capacity fixture only. The two synthetic P conversions are not benchmark kinetics.
function plantFields() {
  const names=Array.from({length:128},(_,i)=>"tracer_"+i);
  names[0]="S_PO4";
  names[16]="X_PP";
  names[34]="S_NH4";
  names[127]="S_IP";
  return names.map(key=>{
    const basis=key.startsWith("tracer_")?"COD":key==="S_NH4"?"N":"P";
    return {key,label:key,unit:"mg "+basis+"/L",basis};
  });
}

function plantCandidate(digester) {
  const components=plantFields().map(({key,unit,basis})=>({name:key,canonical:key,unit,basis}));
  const [from,to]=digester?["X_PP","S_IP"]:["S_PO4","X_PP"];
  const rows=Array.from({length:digester?128:1},(_,i)=>i);
  const zeros=Object.fromEntries(components.map(c=>[c.name,0]));
  return {schema_version:"udm_draft.v2",time_conversion:"compile_to_hours",name:digester?"泥线释磷":"水线储磷",
    components:digester?components.reverse():components,
    parameters:rows.flatMap(i=>[
      {name:"k"+i,unit:"1/h",default_value:0.5,source:"合成工况的一阶转化系数"},
      {name:"w"+i,unit:"1",default_value:1/rows.length,source:"合成工况各并行路径均分转化量"}]),
    definitions:rows.map(i=>({name:"v"+i,expr:"k"+i+"*w"+i+"*"+from,unit:"mg P/(L*h)"})),
    processes:rows.map(i=>({name:"转化"+i,rate_expr:"v"+i,rate_unit:"mg P/(L*h)",
      stoich_expr:{...(i===0 && zeros),[from]:-1,[to]:1}}))};
}

function plantTopology(nodeId) {
  const fields=plantFields(), values=Object.fromEntries(fields.map(f=>[f.key,f.key==="S_PO4"?10:0]));
  const stages=[["feed","input"],["water","udm"],["digester","udm"],["out","output"],["waste","output"]];
  const flows=[["feed","water",10],["water","out",9],["water","digester",2],["digester","water",1],["digester","waste",1]];
  const mapping=[{key:"time",unit:"h"},{key:"flow",unit:"m³/h"},...fields].map(({key,unit})=>({key,column:key,unit}));
  const text=[mapping.map(m=>m.key),[0,10,...Object.values(values)],[4,10,...Object.values({...values,S_NH4:4})]]
    .map(row=>row.join(",")).join("\n");
  const units=Object.fromEntries(fields.map(f=>[f.key,f.unit]));
  return [{kind:"set_components",id:"project",fields},
    ...stages.flatMap(([name,type],i)=>[
      {kind:"add_node",id:nodeId(name),type,label:name,volume:10,x:i*100,y:100},
      {kind:"set_initials",id:nodeId(name),values,units}]),
    ...flows.map(([a,b,flow_rate])=>({kind:"add_edge",id:a+"_"+b,source:nodeId(a),target:nodeId(b),flow_rate})),
    {kind:"import_forcing",id:nodeId("feed"),file:{name:"feed.csv",text,mapping}},
    {kind:"set_flow_rule",id:"feed_water",rule:"inlet"},
    {kind:"set_flow_rule",id:"water_out",rule:"balance"},
    {kind:"set_run_settings",id:"project",settings:{hours:4,steps_per_hour:2}}];
}

test("v1、v2 草稿都能保存完整 128 列矩阵，按字段拒绝超限，草稿大小另行限制",t=>{
  const full=plantCandidate(true);
  const v1={name:"单基准",components:full.components.map(c=>({...c,unit:"mg/L",basis:"COD"})),
    parameters:full.parameters,processes:full.processes.map(({name,stoich_expr})=>({name,rate_expr:"k0*X_PP",stoich:stoich_expr}))};
  for(const [key,draft,column] of [["udm_draft",v1,"stoich"],["udm_draft_v2",full,"stoich_expr"]]) {
    validators.validateContract(key,draft);
    for(const field of ["components","parameters","definitions","processes"].filter(k=>draft[k])) {
      const overflow={...draft,[field]:[...draft[field],draft[field][0]]};
      assert.throws(()=>validators.validateContract(key,overflow),new RegExp("/"+field+" .*"+draft[field].length));
    }
    const broken=structuredClone(draft);
    broken.processes[0][column].extra=1;
    assert.throws(()=>validators.validateContract(key,broken),/stoich.*128/);
  }
  const {projects,entry,file}=fixture(t,{template:"udm_blank"});
  const model=projects.read(entry);
  editTopology(model,plantTopology(id=>id));
  writeJson(file,model);
  const dense=structuredClone(full);
  for(const row of dense.processes) row.stoich_expr=full.processes[0].stoich_expr;
  const args={model_id:model.project_id,expected_revision:model.revision,node_id:"digester",expected_draft_revision:0};
  assert.throws(()=>projects.udm.save(entry,{...args,candidate:dense},"human"),/256 KiB/);
  assert(Buffer.byteLength(JSON.stringify(full))>48*1024);
  projects.udm.save(entry,{...args,candidate:full},"human");
  assert.equal(projects.udm.state(entry,model,"digester").revision,1);
  assert.equal(createBackup(path.dirname(file)).summary.drafts,1);
});

test("128 列、128 过程、256 参数、128 中间量及异序绑定的 CPU 实算", {skip:!process.env.AW_PYTHON},async t=>{
  const {projects,runs,entry,file,jobs}=fixture(t,{template:"udm_blank"});
  const model=projects.read(entry);
  editTopology(model,plantTopology(id=>id));
  model.udm_workspace=templateBindings([["water",plantCandidate(false)],["digester",plantCandidate(true)]]);
  writeJson(file,model);
  const review=await runs.prepare(entry,{model_id:model.project_id,expected_revision:model.revision});
  await runs.start(entry,review.run_id,review.job_sha256,{callId:review.run_id});
  const status=await jobs[0].done;
  assert.equal(status.status,"completed",status.detail);
  const {job,series}=runs.result(entry,review.run_id);
  assert.equal(job.payload.hydraulics.inlets[0].forcing.columns.length,129);
  assert.equal(job.payload.component_schema.components.at(-1),"S_IP");
  for(const node of [series.node_data.water,series.node_data.digester]){
    for(const i of series.timestamps.keys()) assert(Math.abs(node.S_PO4[i]+node.X_PP[i]+node.S_IP[i]-10)<1e-6);
  }
});
