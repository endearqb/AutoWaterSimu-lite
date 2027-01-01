import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { registerResults } from "../host/result-tool.js";
import { byteLimit, readResult } from "../host/results.js";

function fixture() {
  const run_id=randomUUID(), checksum="sha256:"+"a".repeat(64);
  const component_schema={components:["Age","Cl","T"],units:{Age:"h",Cl:"mg/L",T:"K"},
    quantity_classes:{Age:{quantity:"water_age",unit:"h"},T:{quantity:"temperature",unit:"°C"}}};
  const timestamps=Array.from({length:1101},(_,i)=>i*2);
  const nodes=["east","west"].map(node_id=>({node_id,node_type:"tank",label:"水池"}));
  const node_data=Object.fromEntries(nodes.map(({node_id},n)=>[node_id,{
    Age:timestamps.map(i=>i+n),Cl:timestamps.map(i=>1/(1+i+n)),T:timestamps.map(()=>293.15)}]));
  const data={record:{run_id,model_id:"water"},artifact:{checksum},job:{payload:{component_schema,nodes,edges:[]}},
    series:{timestamps,node_data}};
  const entry={capabilityHash:"scope"};
  const runs={result:()=>data,query:(e,op,q)=>readResult(runs,e,q)};
  const args={run_id,expected_hash:checksum,mode:"rows",metric:"node",object_id:"east",
    components:["Age","Cl","T"],indices:[5,0,7]};
  const read=(q={},scope=entry)=>readResult(runs,scope,{...args,...q});
  return {args,runs,read,entry,nodes,timestamps};
}

test("DSH 对改名重排的水池按 ID 读取水龄、余氯和温度，保留指定次序和显示单位", async ()=>{
  const {args,runs,entry,nodes}=fixture();
  const [tool]=registerResults({tools:{register(){}}},runs,{session:()=>entry});
  const exec={agent:{id:"owner"}};
  const before=await tool.execute(args,exec);
  assert.equal(before.ok,true);
  nodes[0].label="新名称";
  nodes.reverse();
  const after=await tool.execute({...args,limit:2},exec);
  assert.deepEqual(after.selection.units,{Age:"h",Cl:"mg/L",T:"°C"});
  assert.equal(after.selection.object_id,"east");
  assert.deepEqual(after.selection.components,args.components);
  assert.deepEqual(after.rows[0],{index:5,time_h:10,values:{Age:10,Cl:1/11,T:20}});
  assert.deepEqual(before.rows.map(r=>r.index),args.indices);
});

test("索引查询分别触发行数与字节上限，跨页顺序及原始值不变",()=>{
  const {read,timestamps}=fixture();
  const indices=timestamps.map((_,i)=>i).reverse();
  for(const components of [["Age"],["Age","Cl","T"]]) {
    const rows=[];
    let cursor;
    do {
      const page=read({indices,components,limit:500,cursor});
      assert.equal(page.page_start,rows.length);
      assert.equal(page.total_rows,indices.length);
      assert(Buffer.byteLength(JSON.stringify(page))<=byteLimit);
      if(!cursor) assert(components.length===1 ? page.returned_rows===500 : page.returned_rows<500);
      rows.push(...page.rows);
      cursor=page.next_cursor;
    } while(cursor);
    assert.deepEqual(rows.map(r=>r.index),indices);
    for(const r of rows) {
      assert.equal(r.time_h,timestamps[r.index]);
      assert.equal(r.values.Age,r.time_h);
      assert.deepEqual(Object.keys(r.values),components);
      if(components.includes("Cl")) assert.equal(r.values.Cl,1/(r.time_h+1));
    }
  }
});

test("索引查询拒绝越界、缺项、重复、混用参数、来源过期和跨条件游标",()=>{
  const {read}=fixture();
  for(const bad of [{indices:[]},{indices:[0,0]},{indices:[-1]},{indices:["1"]},{indices:[1.5]},
    {indices:Array.from({length:2049},(_,i)=>i)},{indices:undefined},{components:undefined},{components:[]},
    {components:["Cl","Cl"]},{components:["absent"]},{components:[null]},{components:[""]},
    {mode:"state"},{metric:"effluent"},{object_id:undefined},{object_id:"absent"},{from_h:1},{to_h:2},
    {time_h:0},{index:0},{anchor_index:1},{component:"Age"},{compare_run_id:randomUUID()},
    {compare_run_ids:[randomUUID()]}]) assert.throws(()=>read(bad),{code:"INVALID_QUERY"});
  assert.throws(()=>read({indices:[1101]}),{code:"POINT_NOT_FOUND"});
  assert.throws(()=>read({expected_hash:"stale"}),{code:"STALE_REFERENCE"});
  const {next_cursor:cursor}=read({limit:1});
  for(const change of [{indices:[0,5,7]},{components:["T","Cl","Age"]},{object_id:"west"}])
    assert.throws(()=>read({cursor,...change}),{code:"INVALID_CURSOR"});
  assert.throws(()=>read({cursor},{capabilityHash:"other"}),{code:"INVALID_CURSOR"});
});
