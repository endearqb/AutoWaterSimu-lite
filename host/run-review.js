import { Fault } from "../shared/fault.js";
import { compareFrozen } from "./scenarios.js";

export function compactReview(review) {
  const {reactors, flows, inlets, transfers, node_id:_node, udm:_udm, binding:_binding, ...summary} = review.input_summary;
  const versions = new Map();
  for (const {binding,udm} of reactors) {
    const key = JSON.stringify([binding.model_id,binding.version,binding.hash]);
    if (!versions.has(key)) versions.set(key,{name:udm.name,version:binding.version,hash:binding.hash,count:0});
    versions.get(key).count++;
  }
  return {...review,input_summary:{...summary,
    counts:{reactors:reactors.length,hydraulic:flows.length,inlets:inlets.length,transfers:transfers.reduce((n,g)=>n+g.edges,0),
      versions:versions.size, overrides:reactors.filter(r=>Object.keys(r.binding.parameter_overrides).length).length},
    versions:[...versions.values()].slice(0,8), reactors:[], flows:[], inlets:[], transfers:[]}};
}

export function reviewDetails(runs,entry,{run_id,job_sha256,section = "reactors",node_id,offset = 0}) {
  const {p} = runs.intent(entry,run_id,job_sha256);
  const {reactors,flows,inlets,transfers} = p.review.input_summary;
  if (section === "network") {
    const g=p.model.editor;
    return {flows,inlets,transfers,network_editor:{nodes:g.nodes.map(n=>({id:n.id,type:n.type,data:{label:n.data.label,volume:n.data.volume}})),
      edges:g.edges.map(e=>({id:e.id,source:e.source,target:e.target,data:{kind:e.data?.kind,group:e.data?.group,flow_rule:e.data?.flow_rule}})),
      metadata:{...(g.metadata?.quantity_kinds && {quantity_kinds:g.metadata.quantity_kinds}),component_schema:g.metadata?.component_schema,customParameters:g.metadata?.customParameters,
        transfer_groups:g.metadata?.transfer_groups,transfer_display:g.metadata?.transfer_display}}};
  }
  if (section !== "reactors" || !Number.isSafeInteger(offset) || offset < 0 || (node_id !== undefined && typeof node_id !== "string"))
    throw new Fault("INVALID_INPUT",422,"选择有效的节点或明细位置");
  const index = node_id === undefined ? offset : reactors.findIndex(r=>r.node_id===node_id);
  if (index < 0 || (index >= reactors.length && (index !== 0 || node_id !== undefined))) throw new Fault("OBJECT_NOT_FOUND",404);
  return {index,total:reactors.length,reactors:reactors.slice(index,index+1).map(r=>{
    const n=p.model.editor.nodes.find(n=>n.id===r.node_id);
    return {...r,label:n.data.label||n.id,volume:n.data.volume};
  })};
}

export function reviewReceipt(runs,entry,review,baseId) {
  const receipt = compactReview(review);
  if (baseId === undefined) return receipt;
  const base = runs.scenarios.load(entry,baseId), {p} = runs.intent(entry,review.run_id,review.job_sha256);
  const diff = compareFrozen(base,{model:p.model,job:p.job,info:review});
  receipt.comparison = {base:base.info.name,base_scenario_id:baseId,
    groups:Object.fromEntries(Object.entries(diff).map(([kind,rows])=>[kind,{changes:rows.length,
      objects:new Set(rows.flatMap(r=>r.nodes)).size}]))};
  return receipt;
}
