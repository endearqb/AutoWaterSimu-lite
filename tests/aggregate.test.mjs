import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readResult, byteLimit } from "../host/results.js";

function sample(times, values, flows = times.map(() => 100)) {
  const run_id = randomUUID(), sha256 = "a".repeat(64);
  const payload = {
    component_schema: { components:["X"], unit:"mg/L" },
    nodes: [{ node_id:"basin", node_type:"tank" }, { node_id:"sink", is_outlet:true, node_type:"output" }],
    edges: [{ edge_id:"water", source_node_id:"basin", target_node_id:"sink" }],
  };
  const series = { timestamps:times, node_data:{basin:{X:values}}, edge_data:{water:{flow_rate:flows}} };
  const result = () => ({ model:{}, record:{run_id}, artifact:{checksum:sha256}, job:{payload}, series });
  const read = (q = {}) => readResult({result}, {capabilityHash:"aggregate"}, {
    run_id, mode:"aggregate", metric:"effluent", object_id:"sink", component:"X",
    statistics:["mean","total_load"], expected_hash:sha256, ...q,
  });
  return {read, payload, series, sha256};
}
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-11, a+" != "+b);

test("aggregate derives flow-weighted effluent from every transformed boundary, and a single edge", () => {
  const {read,payload,series,sha256} = sample([0,1,2],[10,10,10]);
  const first = read();
  assert.equal(first.sources[0].sha256,sha256);
  assert.equal(first.rows[1].value,2);
  assert.equal(first.rows[1].unit,"kg");
  payload.edges[0].concentration_transform = {X:{a:2,b:5}};
  payload.edges.push({edge_id:"return",source_node_id:"extra",target_node_id:"sink"});
  payload.nodes.push({node_id:"extra", node_type:"tank"});
  series.node_data.extra = {X:[10,30,40]};
  series.edge_data.return = {flow_rate:[100,300,100]};
  const {rows:[mean,total],selection} = read();
  assert.equal(selection.saved_points,3);
  assert.equal(mean.denominator,600);
  assert.equal(mean.numerator,16500);
  assert.equal(mean.value,27.5);
  assert.equal(total.value,16.5);
  assert.equal(read({metric:"edge",object_id:"water"}).rows[0].value,25);
  assert.equal(read({metric:"edge",object_id:"return"}).rows[1].value,11.5);
  payload.component_schema.unit="mol/m³";
  const mol=read().rows[1];
  assert.deepEqual([mol.value,mol.unit],[16500,"mol"]);
});

test("水流边的逐点读数和证据按同一套变换、零流量与分位规则返回",()=>{
  const {payload,read}=sample([0,1,2],[2,3,4],[5,0,6]);
  payload.edges[0].concentration_transform={X:{a:2,b:1}};
  const opts={metric:"edge",object_id:"water",statistics:undefined};
  const {rows}=read({...opts,mode:"rows"});
  assert.deepEqual(rows.map(v=>v.a),[5,null,9]);
  assert.equal(rows[1].a_reason,"ZERO_FLOW");
  const win=read({...opts,statistics:["quantile"],p:.5});
  assert.equal(win.rows[0].value,7);
  assert.equal(win.rows[0].samples,2);
  const evidence=read({...opts,mode:"evidence",index:2});
  assert.equal(evidence.point.a,9);
  assert.equal(evidence.rows[0].edge_concentration_mg_L,9);
  assert.match(evidence.rows[0].transform_path,/edges\/0/);
});

test("自定义计量按报表单位返回浓度均值与累计量，采用冻结的换算因子",()=>{
  const {read,payload}=sample([0,1],[24,48],[2,4]);
  const kind={key:"stock",label:"商品",base_unit:"件",report_unit:"箱",units:[{symbol:"箱",factor:12,source:"统一包装"}]};
  Object.assign(payload.component_schema,{units:{X:"件/m³"},authored_units:{X:"箱/m³"},quantity_kinds:[kind]});
  const {rows:[mean,total]}=read();
  close(mean.value,10/3);
  assert.equal(mean.unit,"箱/m³");
  assert.deepEqual([total.value,total.unit],[10,"箱"]);
});

test("non-uniform saved grid integrates Q and QC separately, interpolates boundaries, quantiles only use original points", () => {
  const {read} = sample([0,1,4],[0,12,0],[10,20,10]);
  const q = {from_h:0.5,to_h:2.5,statistics:["mean","total_load","exceedance","quantile"],p:0.25,threshold:9};
  const page = read(q), {rows:[m,l,x,p],selection:s}=page;
  assert.equal(s.saved_points,1);
  assert.deepEqual([s.start.left_index,s.start.right_index,s.start.value],[0,1,6]);
  assert.deepEqual([s.end.left_index,s.end.right_index,s.end.value],[1,2,6]);
  assert.equal(m.denominator,35);
  assert.equal(m.numerator,360);
  close(m.value,360/35);
  close(l.value,0.36);
  assert.deepEqual([x.count,x.value,x.starts_above,x.ends_above],[1,1,false,false]);
  assert.equal(p.value,12);
  const n = read({...q,metric:"node",object_id:"basin"}).rows;
  assert.equal(n[0].value,9);
  assert.equal(n[1].value,null);
  assert.equal(n[1].reason,"NO_FLOW_PATH");
  assert.equal(read({statistics:["quantile"],p:0.75}).rows[0].value,6);
  assert.ok(Buffer.byteLength(JSON.stringify(page))<byteLimit);
});

test("zero flow has zero transported material, no mixed reading, and never bridges missing intervals", () => {
  const {read} = sample([0,1,2,3,4],[10,10,10,10,10],[100,100,0,100,100]);
  const q={statistics:["mean","total_load","exceedance","quantile"],threshold:8,p:0.5};
  const {rows:[m,l,x,p],selection:s}=read(q);
  assert.equal(s.coverage_h,2);
  assert.equal(m.value,10);
  assert.equal(l.value,3);
  assert.equal(x.count,2);
  assert.equal(x.value,2);
  assert.equal(p.samples,4);
  const zero=sample([0,1],[10,10],[0,0]).read(q).rows;
  assert.deepEqual(zero.map(r=>r.value),[null,0,null,null]);
  assert.equal(zero[0].reason,"ZERO_FLOW");
  const one=read({...q,from_h:1,to_h:1});
  assert.deepEqual(one.rows.map(r=>r.value),[null,0,0,10]);
  assert.equal(one.selection.start.value,10);
  const between=read({...q,from_h:0.25,to_h:0.25});
  assert.equal(between.selection.start.interpolated,true);
  assert.equal(between.rows[3].reason,"NO_SAMPLES");
});

test("strict threshold splits at equality; shared endpoints join only when strictly above", () => {
  const {read}=sample([0,1,2,3,4],[4,2,3,4,1]);
  const exceed=(from_h,to_h)=>read({statistics:["exceedance"],threshold:2,from_h,to_h}).rows[0];
  const all=exceed(0,4),left=exceed(0,2),right=exceed(2,4);
  assert.equal(all.count,2);
  assert.equal(left.count+right.count-Number(left.ends_in_event&&right.starts_in_event),all.count);
  close(all.value,3+2/3);
  close(all.value,left.value+right.value);
});

test("an above-threshold cut point without adjacent coverage never merges two events", () => {
  for (const flows of [[1,1,0,1,1,1,1],[1,1,1,1,0,1,1]]) {
    const {read}=sample([0,1,2,3,4,5,6],flows.map(()=>10),flows);
    const check=(from_h,to_h)=>read({statistics:["exceedance"],threshold:8,from_h,to_h}).rows[0];
    const left=check(0,3),right=check(3,6),all=check(0,6);
    assert.ok(left.ends_above && right.starts_above);
    assert.equal(left.ends_in_event,!!flows[2]);
    assert.equal(right.starts_in_event,!!flows[4]);
    assert.equal(all.count,2);
    assert.equal(left.count+right.count-Number(left.ends_in_event&&right.starts_in_event),all.count);
    assert.equal(left.value+right.value,all.value);
    const only=check(3,3);
    assert.ok(!only.starts_in_event && !only.ends_in_event);
  }
});

test("aggregate rejects invalid targets, parameters, stale artifacts, extrapolation and cross-mode field leaks", () => {
  const {read}=sample([0,1,4],[1,2,3]);
  for (const q of [{metric:"load"},{metric:"edge",object_id:"bad"},{object_id:undefined},{component:undefined},
    {statistics:[]},{statistics:["mean","mean"]},{statistics:"mean"},{statistics:["other"]},
    {to_h:4.1},{from_h:3,to_h:2},{threshold:0},{statistics:["exceedance"]},{statistics:["quantile"],p:1.5},
    {statistics:["quantile"],p:NaN},{statistics:["exceedance"],threshold:Infinity},
    {compare_run_id:randomUUID()},{compare_run_ids:[randomUUID()]},{mode:"summary"},{index:0}])
    assert.throws(()=>read(q),{code:"INVALID_QUERY"},JSON.stringify(q));
  assert.throws(()=>read({expected_hash:"b".repeat(64)}),{code:"STALE_REFERENCE"});
});
