import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Projects,digest,writeJson} from "../host/projects.js";
import {templateBindings,appliedCandidate} from "../host/udm.js";
import {registerModelTools} from "../host/model-tool.js";
import {approvalReason} from "../host/proposal-approval.js";
// Shared synthetic store model for numerical, tool and installed-host acceptance.
import example from "../shared/udm-example.json" with {type:"json"};

const storeCandidate = {
  schema_version:"udm_draft.v2", name:"门店计提", time_conversion:"compile_to_hours", definitions:[],
  components:[{name:"goods",canonical:"goods",unit:"mg/L",basis:"goods"},
    {name:"fee",canonical:"fee",unit:"mg/L",basis:"CNY"}],
  parameters:[["k","1/h",0.1],["f_promo","1",1],["f_season","1",1],["price","g CNY/g goods",2]]
    .map(([name,unit,default_value]) => ({name,unit,default_value,source:"合成验收工况"})),
  processes:[{name:"销售计提", rate_expr:"k*f_promo*f_season*goods", rate_unit:"g goods/(m3*h)",
    stoich_expr:{goods:-1,fee:"price"}}],
};

function storeGraph(count) {
  const g = structuredClone(example);
  g.name = "门店参数验收";
  g.metadata.component_schema.components = ["goods","fee"];
  g.metadata.customParameters = storeCandidate.components.map(c => ({name:c.name,unit:c.unit,basis:c.basis}));
  const nodes = Array.from({length:count}, (_,i) => ({id:"store"+(i+1), type:"udm",
    position:{x:210, y:i*95}, data:{label:"门店"+(i+1),volume:10,goods:8,fee:1}}));
  g.nodes = [{id:"feed",type:"input",position:{x:0,y:0}, data:{label:"供货",volume:1,goods:10,fee:0}}, ...nodes,
    {id:"out",type:"output",position:{x:425,y:0},data:{label:"销售排口",volume:1,goods:0,fee:0}}];
  g.edges = nodes.flatMap(n => [["feed",n.id],[n.id,"out"]].map(([source,target]) =>
    ({id:source+"_"+target,source,target,data:{flow_rate:10,concentration_transform:{}}})));
  g.ui_state.zones = [{id:"east",label:"东区",color:"blue",node_ids:nodes.slice(0,Math.ceil(count/2)).map(n=>n.id)}];
  return g;
}

function fixture(t) {
  const temp=fs.mkdtempDisposableSync(path.join(fs.realpathSync(os.tmpdir()),"aw-combined-"));
  t.after(()=>temp.remove());
  const db=new Projects(temp.path);
  writeJson(db.registry,[]);
  const entry=db.createWorkspace("owner",digest("owner"),undefined,"udm_blank");
  const model=db.read(entry);
  model.editor=storeGraph(2);
  model.udm_workspace=templateBindings([["store1",storeCandidate],["store2",storeCandidate]]);
  model.udm_workspace.bindings.store2=structuredClone(model.udm_workspace.bindings.store1);
  model.udm_workspace.bindings.store2.parameter_overrides.k=0.5;
  writeJson(db.file(entry,entry.projectId),model);
  const store=db;
  const tools={};
  registerModelTools({tools:{register:t=>{tools[t.name]=t;}}},store,
    {schema:{type:"object",additionalProperties:true},render:()=>[]});
  const read=()=>store.read(entry);
  const base=()=>({model_id:entry.projectId,expected_revision:read().revision,expected_generation:store.catalog(entry).generation});
  const parameter={node_id:"store1",parameter:"k",old_value:null,value:0.3,unit:"1/h"};
  const args=()=>({mode:"preview",project_id:entry.projectId,expected_revision:read().revision,expected_generation:base().expected_generation,
    topology:[{kind:"set_initials",id:"store1",values:{goods:18},units:{goods:"mg/L"},volume:12}],
    parameter_overrides:[parameter]});
  const preview=req=>tools.aw_update_model.execute(req,{agent:{id:entry.sessionId}});
  const decide=({proposal_id,digest},decision)=>store.decide(entry,proposal_id,decision,digest);
  const undo=({proposal_id})=>store.undo(entry,proposal_id);
  const auto=()=>store.setApplyMode(entry,"auto");
  const inspect=req=>tools.aw_read_model.execute(req,{agent:{id:entry.sessionId}});
  return {store,entry,read,base,parameter,args,preview,decide,undo,auto,inspect};
}

  test("DSH 正式合并预览，拒绝不写，手动或自动只写一次，整单撤销",{skip:!process.env.AW_PYTHON},async t=>{
    const f=fixture(t), initial=f.read();
    const veto=await f.preview(f.args());
    assert.equal(veto.status,"pending");
    const reason=approvalReason(f.store.proposal(f.entry,veto.proposal_id));
    assert.match(reason,/goods/);
    assert.match(reason,/k .*0.3 1\/h/);
    f.decide(veto,"reject");
    const review=await f.inspect({view:"review",proposal_id:veto.proposal_id});
    assert.equal(review.status,"rejected");
    assert.equal(review.owner,undefined);
    const object=await f.inspect({view:"object",object_id:"store1"});
    assert.equal(object.udm.node_id,"store1");
    assert.deepEqual(f.read(),initial);
    for (const automatic of [false,true]) {
      const before=f.read();
      if (automatic) f.auto();
      const payload=f.args();
      const p=await f.preview(payload);
      if (!automatic) {
        assert.equal(p.status,"pending");
        assert.deepEqual(f.read(),before);
        f.decide(p,"approve");
        f.decide(p,"approve");
      } else assert.equal(p.status,"applied");

      const after=f.read();
      assert.equal(after.revision,before.revision+1);
      const changed=after.editor.nodes.find(n=>n.id==="store1");
      assert.deepEqual([changed.data.goods,changed.data.volume],[18,12]);
      assert.deepEqual(after.udm_workspace.bindings.store1.parameter_overrides,{k:0.3});
      assert.deepEqual(after.udm_workspace.bindings.store2,before.udm_workspace.bindings.store2);
      assert.equal(f.store.undoable(f.entry).proposal_id,p.proposal_id);
      f.undo(p);
      const restored=f.read();
      assert.equal(restored.revision,before.revision+2);
      assert.deepEqual(restored.editor,before.editor);
      assert.deepEqual(restored.udm_workspace,before.udm_workspace);
      assert.equal(f.store.undoable(f.entry),null);

    }
  });
  test("DSH 指定池旧覆盖值、单位、重复字段和未应用草稿冲突均零写入",{skip:!process.env.AW_PYTHON},async t=>{
    const f=fixture(t), before=f.read();
    for (const [overrides,code] of [
      [[{...f.parameter,old_value:0.1}],"OLD_VALUE_CONFLICT"],
      [[f.parameter,{...f.parameter,node_id:"store2",old_value:0.5,unit:"1/d"}],"UNIT_MISMATCH"],
      [[f.parameter,f.parameter],"DUPLICATE_FIELD"],
      [[{...f.parameter,extra:true}],"INVALID_ARGS"],
    ]) await assert.rejects(f.preview({...f.args(),parameter_overrides:overrides}),{code});
    assert.deepEqual(f.read(),before);
    const malformed=f.args();
    delete malformed.topology[0].values;
    await assert.rejects(f.preview(malformed),{code:"INVALID_CHANGES"});
    assert.deepEqual(f.read(),before);
    assert.equal(f.store.latest.has(f.entry.sessionId),false);
    const p=await f.preview(f.args());
    f.store.udm.save(f.entry,{...f.base(),node_id:"store1",expected_draft_revision:0,
      candidate:appliedCandidate(before,"store1")},"human");
    assert.throws(()=>f.decide(p,"approve"),{code:"DRAFT_CONFLICT"});
    await assert.rejects(f.preview(f.args()),{code:"DRAFT_CONFLICT"});
    assert.deepEqual(f.read(),before);
  });
