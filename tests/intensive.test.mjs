import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {templateDocument} from "../host/templates.js";
import {componentFields, importDocument, missingInitials, setField} from "../shared/document.js";
import {buildJob} from "../host/build-job.js";
import {editTopology} from "../host/topology.js";
import {readResult} from "../host/results.js";
import {massPoint} from "../host/engineering.js";
import {sankeyPoint} from "../host/result-sankey.js";
import {applyContinuation} from "../host/continuation.js";
import validators from "../lib/contracts.cjs";
const now="2026-12-16T00:00:00Z";
const T={key:"Temp",label:"水温",quantity_class:"intensive",quantity:"temperature",unit:"°C",range:{min:-20,max:45}};
const age={key:"Age",label:"水龄",quantity_class:"intensive",quantity:"water_age",unit:"h"};
const cp={mixing_weight:"specific_heat",specific_heat:{value:4.18,unit:"kJ/(kg·K)",source:"试验给定常量"}};
const base=()=>importDocument(templateDocument("mixed_tank"),"one",now);
const compile=model=>buildJob(model,{id:randomUUID(),now,owner:"one",seconds:600}).job;
function declare(m,extra=[T,age]) {
  editTopology(m,[{kind:"set_components",id:"project",fields:[...componentFields(m.editor),...extra]}]);
}
test("新节点不臆填强度量，允许范围不含零的温度可同批给初值，批量只补缺项",()=>{
  const m=base();
  declare(m,[{...T,range:{min:5,max:30}},age]);
  const fill=(node_ids,values)=>({kind:"fill_missing_initials",id:"project",node_ids,values});
  const add=(id,type)=>({kind:"add_node",id,type,label:id,x:100,y:200,volume:1});
  editTopology(m,[add("warm","tank"),{kind:"set_initials",id:"warm",values:{Temp:7,Age:0},units:{Temp:"°C",Age:"h"}},
    add("lag","tank")]);
  const absent=missingInitials(m.editor);
  assert.equal(absent.length,4);
  assert.deepEqual(absent.at(-1),{node:"lag",type:"tank",components:["Temp","Age"]});
  assert.equal(m.editor.nodes.at(-1).data.COD,0);
  assert.throws(()=>compile(m),e=>e.code==="MISSING_INITIAL" && e.context.count===8);
  editTopology(m,[fill(m.editor.nodes.map(n=>n.id),{Temp:10,Age:1})]);
  assert.deepEqual(missingInitials(m.editor),[]);
  assert.equal(m.editor.nodes.find(n=>n.id==="warm").data.Temp,7);
  const blank=importDocument(templateDocument("udm_blank"),"blank",now);
  declare(blank,[T,age,{key:"COD",unit:"mg COD/L",basis:"COD",label:"COD"}]);
  editTopology(blank,[add("out","output")]);
  for (const invalid of [{Temp:-21},{Age:-1},{COD:-1}])
    assert.throws(()=>editTopology(blank,[fill(["out"],invalid)]));
  editTopology(blank,[fill(["out"],{Temp:-5,Age:0,COD:10})]);
  assert.equal(blank.editor.nodes[0].data.Temp,-5);
  assert.deepEqual(missingInitials(blank.editor),[]);
});

function model() {
  const m=base();
  declare(m);
  editTopology(m,m.editor.nodes.map(n=>({kind:"set_initials",id:n.id,
    values:{Temp:n.type==="input" ? -10 : 20,Age:0}})));
  return m;
}

test("legacy fields retain v1 and default classes never change the frozen payload; v2 declarations survive project and graph import",()=>{
  const m=base(),a=compile(m).payload;
  editTopology(m,[{kind:"set_components",id:"project",fields:componentFields(m.editor).map(f=>({...f,quantity_class:"extensive"}))}]);
  const b=compile(m).payload;
  assert.equal(m.schema_version,"aw_project.v1");
  assert.deepEqual({...a,simulation_input_id:b.simulation_input_id},b);
  const typed=model(), job=compile(typed);
  assert.equal(typed.schema_version,"aw_project.v2");
  assert.equal(typed.editor.schema_version,"canvas_graph.v2");
  assert.equal(job.payload.schema_version,"simulation_input.v2");
  for(const data of [typed,typed.editor]) {
    const copy=importDocument(data,"new",now);
    assert.deepEqual(componentFields(copy.editor),componentFields(typed.editor));
    assert.equal(copy.schema_version,"aw_project.v2");
  }
  assert.throws(()=>importDocument({...typed,schema_version:"aw_project.v1"},"copy",now));
  assert.throws(()=>importDocument({...typed.editor,schema_version:"canvas_graph.v1"},"copy",now));
  assert.throws(()=>validators.validateContract("simulation_input",{...job.payload,schema_version:"simulation_input.v1"}));
  const p=job.payload;
  assert.equal(p.component_schema.units.Temp,"K");
  assert.equal(p.component_schema.quantity_classes.Temp.unit,"°C");
  assert.equal(p.component_schema.quantity_classes.Temp.mixing_weight,"flow");
  assert.equal(p.nodes.find(n=>n.is_inlet).initial_concentrations.Temp,263.15);
  assert.equal(p.component_schema.quantity_classes.Age.source_per_h,1);
});

test("strong declarations, limits and Celsius/Kelvin conversion reject missing provenance, invalid ranges, material transforms and negative age",()=>{
  for (const f of [{...T,unit:"F"},{...T,basis:"COD"},{...T,quantity_class:"extensive"},{...age,quantity:"other"},
    {...T,range:{min:34,max:12}},{...T,range:{min:-274}},{...T,range:{max:Infinity}},{...age,range:{min:-1}},
    {...T,mixing_weight:"other"},{...age,...cp},{...T,...cp,specific_heat:{...cp.specific_heat,value:0}},
    {...T,...cp,specific_heat:{...cp.specific_heat,source:""}}])
    assert.throws(()=>declare(base(),[f]),{code:"INVALID_TOPOLOGY"});
  const m=model();
  const set=(component,value)=>setField(m.editor,{object_id:"n_tank",object_type:"node",field:"concentration",component,value});
  assert.throws(()=>set("Temp",46),/Temp.*°C/);
  assert.throws(()=>set("Age",-1),/Age.*h/);
  set("Temp",-20);
  editTopology(m,[{kind:"set_initials",id:"n_tank",values:{Temp:268.15},units:{Temp:"K"}}]);
  assert.equal(m.editor.nodes.find(n=>n.id==="n_tank").data.Temp,-5);
  const kinds=componentFields(m.editor).map(f=>f.key==="Temp"?{...f,...cp}:f);
  editTopology(m,[{kind:"set_components",id:"project",fields:kinds}]);
  assert.deepEqual(compile(m).payload.component_schema.quantity_classes.Temp.specific_heat,cp.specific_heat);
  assert.throws(()=>setField(m.editor,{object_id:"e_in_tank",object_type:"edge",field:"a",component:"Temp",value:2}));
  const p=structuredClone(m);
  p.editor.nodes[0].data.Temp=91;
  assert.throws(()=>importDocument(p,"copy",now),/Temp.*°C/);
});

test("K 输入正好落在申报的 °C 小数上限时保留端点，真实超限仍被拒绝",()=>{
  const m=base(), max=15.1;
  declare(m,[{...T,range:{max}}]);
  const initial=v=>editTopology(m,[{kind:"set_initials",id:"n_in",values:{Temp:v},units:{Temp:"K"}}]);
  initial(288.25);
  const inlet=m.editor.nodes.find(n=>n.id==="n_in");
  assert.equal(inlet.data.Temp,max);
  assert.throws(()=>initial(288.25000001),/Temp.*°C/);
  const mapping=[["time","h"],["flow","m³/h"],["COD","mg/L"],["Temp","K"]].map(([key,unit])=>({key,column:key,unit}));
  const file={name:"limit.csv",mapping,text:"time,flow,COD,Temp\n0,100,3,288.25\n4,100,5,283.15"};
  editTopology(m,[{kind:"import_forcing",id:"n_in",file}]);
  assert.equal(inlet.forcing.values[0][2],max);
});

test("temperature inlets use the declared affine unit and are checked before slicing",()=>{
  const m=model();
  const mapping=[["time","h"],["flow","m³/h"],["COD","mg/L"],["Temp","K"],["Age","h"]].map(([key,unit])=>({key,column:key,unit}));
  const file={name:"winter",mapping,text:"time,flow,COD,Temp,Age\n0,100,3,268.15,0\n4,100,5,283.15,1"};
  editTopology(m,[{kind:"import_forcing",id:"n_in",file},{kind:"set_flow_rule",id:"e_in_tank",rule:"inlet"},{kind:"set_flow_rule",id:"e_tank_out",rule:"balance"}]);
  assert.equal(m.editor.nodes[0].forcing.values[0][2],-5);
  const s=compile(m).payload.hydraulics.inlets[0].forcing;
  assert.equal(s.values[0][2],268.15);
  assert.equal(s.units[2],"K");
  const op=text=>editTopology(m,[{kind:"import_forcing",id:"n_in",file:{...file,text}}]);
  assert.throws(()=>op(file.text.replace("268.15","3000")),/Temp.*°C/);
  assert.throws(()=>op(file.text.replace("268.15,0","268.15,-1")),/Age/);
});

test("同一物料轨迹加入温度和水龄后，全厂物料账、桑基和闭合率保持一致",async()=>{
  const run_id=randomUUID(),entry={capabilityHash:"closure"};
  async function report(m) {
    const job=compile(m),p=job.payload;
    const node_data=Object.fromEntries(p.nodes.map(n=>[n.node_id,{
      volume:[10,10],COD:n.is_inlet ? [12,12] : [1,5],
      ...(p.component_schema.quantity_classes && {Temp:[273.15,293.15],Age:[0,1]}),
    }]));
    const edge_data=Object.fromEntries(p.edges.map(e=>[e.edge_id,{flow_rate:[100,100]}]));
    const source={model:m,job,record:{run_id,model_id:m.project_id,source_revision:1},artifact:{checksum:"hash"},
      series:{node_data,edge_data,timestamps:[0,1]}};
    const runs={projects:{read:()=>m},result:()=>source};
    const {selection,rows}=await readResult(runs,entry,{mode:"sankey",run_id,component:"COD",index:1,from_h:0});
    assert.ok(Number.isFinite(selection.closure_percent));
    assert.ok(rows.length);
    const ledger=massPoint(runs,entry,{run_id,index:1,component:"COD"});
    return {selection,rows,ledger};
  }
  assert.deepEqual(await report(model()),await report(base()));
});

test("frozen state, evidence, curve and outlet keep intensive readings, every material path excludes them",async()=>{
  const m=model(),job=compile(m),p=job.payload,run_id=job.request_id;
  const node_data=Object.fromEntries(p.nodes.map(n=>[n.node_id,{volume:[1,1],COD:[7,7],Temp:[268.15,283.15],Age:[0,1]}]));
  const edge_data=Object.fromEntries(p.edges.map(e=>[e.edge_id,{flow_rate:[100,100]}]));
  const source={model:m,job,record:{run_id,model_id:m.project_id,source_revision:1},artifact:{checksum:"hash"},
    series:{node_data,edge_data,timestamps:[0,1]}};
  const runs={result:()=>source},entry={capabilityHash:"test"};
  const q={run_id,component:"Temp",object_id:"n_out",metric:"effluent"};
  const read=args=>readResult(runs,entry,{...q,...args});
  for(const mode of ["point","curve","rows"]) {
    const r=read({mode,...(mode==="point" && {index:0})});
    assert.equal(r.rows[0].a,-5);
    assert.equal(r.selection.unit,"°C");
  }
  const evidence=read({mode:"evidence",index:0}).rows[0];
  assert.equal(evidence.edge_concentration,-5);
  assert.ok(!Object.keys(evidence).some(k=>k.startsWith("load")));
  const frame=readResult(runs,entry,{run_id,mode:"frame",component:"Temp",index:0});
  assert.equal(frame.frame.unit,"°C");
  assert.equal(frame.frame.range.lo,-5);
  assert.equal(frame.frame.range.positive_lo,10);
  assert.ok(frame.rows.filter(r=>r.kind==="node").every(r=>r.a===-5));
  const state=readResult(runs,entry,{run_id,mode:"state"});
  assert.equal(state.selection.units.Temp,"°C");
  assert.equal(state.rows[0].values.Temp,10);
  const win=read({mode:"aggregate",statistics:["mean","total_load"]});
  assert.equal(win.rows[0].value,2.5);
  assert.equal(win.rows[1].reason,"INTENSIVE_QUANTITY");
  assert.equal(win.rows[1].value,null);
  assert.throws(()=>read({mode:"point",metric:"load",index:0}),/强度量/);
  assert.throws(()=>massPoint(runs,entry,{...q,index:0}),/强度量/);
  await assert.rejects(sankeyPoint(runs,entry,{run_id,index:0,component:"Temp"}),/强度量/);
  await assert.rejects(read({mode:"engineering",metric:"inventory",object_id:"n_tank",index:0}),/强度量/);
  assert.deepEqual(massPoint(runs,entry,{run_id,index:0}).components,["COD"]);
  const child=compile(m).payload;
  applyContinuation(child,m,source,0);
  assert.equal(child.nodes.find(n=>n.node_type==="tank").initial_concentrations.Temp,268.15);
});
