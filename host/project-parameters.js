import validators from "../lib/contracts.cjs";
import { Fault } from "../shared/fault.js";
import { resolveTarget } from "./batch-table.js";
import { digest } from "./projects.js";
const basisDigest=model=>digest(JSON.stringify(model));
const editLimit=32;
import { appliedCandidate, validateKinetics } from "./udm.js";

const invalid=message=>new Fault("INVALID_CHANGES",422,message);
const conflict=()=>new Fault("REVISION_CONFLICT",409,"预览期间已修改模型，请重新核对初值和参数");

function checkInputs(args) {
  const {topology=[],changes=[],parameter_overrides:parameters}=args;
  if (!Number.isSafeInteger(args.expected_generation)) throw invalid("请给出当前项目目录代次 expected_generation");
  if (!Array.isArray(changes) || !Array.isArray(topology) || !changes.length && !topology.length) throw invalid("请同批给出初值修改");
  if (!validators.parameter_overrides(parameters)) throw invalid("逐项给出池、参数、单位、旧覆盖值和新覆盖值，null 表示无覆盖");
  if (topology.length+changes.length+parameters.length>editLimit) throw invalid("初值与参数修改合计不能超过 "+editLimit+" 项");
  const seen=new Set(), nodes=new Set();
  function add(node,field,name) {
    const key=JSON.stringify([node,field,name]);
    if (seen.has(key)) throw new Fault("DUPLICATE_FIELD",422,"同一字段被重复修改",{node_id:node,field:name??field});
    seen.add(key);
    nodes.add(node);
  }
  for (const op of topology) {
    if (op?.kind!=="set_initials" || !op.units || !op.values || typeof op.values!=="object" || Array.isArray(op.values))
      throw invalid("合并修改只接受带 values 和 units 的 set_initials 和初值数值变更");
    for (const component of Object.keys(op.values)) add(op.id,"concentration",component);
    if (op.volume!==undefined) add(op.id,"volume");
  }
  for (const op of changes) {
    if (op?.object_type!=="node" || !["concentration","volume"].includes(op.field))
      throw invalid("changes 只接受节点初值和容积");
    if (Object.keys(op).some(k=>!["object_type","object_id","field","component","unit","old_value","value"].includes(k)) ||
        (op.field==="concentration")!==Object.hasOwn(op,"component"))
      throw invalid("浓度修改必须指定组分，容积修改不能附带组分");
    add(op.object_id,op.field,op.component);
  }
  for (const {node_id,parameter} of parameters) add(node_id,"udm_parameter",parameter);
  return nodes;
}

// Build one proposal on a disposable model. In particular no intermediate
// preview can be approved while kinetics validation is still in flight.
export async function previewParameters(projects,entry,args,source,signal,assertAccess) {
  const udm=projects.udm;
  signal=AbortSignal.any([udm.shutdown.signal,signal].filter(Boolean));
  signal.throwIfAborted();
  const nodes=checkInputs(args);
  const before=projects.current(entry,args.project_id,args.expected_revision);
  for (const op of args.topology??[]) {
    for (const component of Object.keys(op.values))
      resolveTarget(before,{kind:"initial",component},op.id);
    if (op.volume!==undefined) resolveTarget(before,{kind:"volume"},op.id);
  }
  for (const op of args.changes??[])
    resolveTarget(before,{kind:op.field==="volume"?"volume":"initial",component:op.component},op.object_id);
  const previous=projects.latest.get(entry.sessionId);
  const {model,details}=projects.prepareEdits(entry,args,true);
  if (details.base_hash!==basisDigest(before)) throw conflict();
  const stamps=new Map(), candidates=new Map(), edits=new Map();
  for (const id of nodes) {
    if (!Object.hasOwn(before.udm_workspace?.bindings??{},id)) continue;
    stamps.set(id,udm.overrideStamp(entry,before,id));
  }
  for (const {node_id,parameter,old_value,value,unit} of args.parameter_overrides) {
    const target=resolveTarget(model,{kind:"udm_parameter",parameter},node_id,candidates);
    const context={node_id,field:parameter,unit:target.unit};
    if (unit!==target.unit) throw new Fault("UNIT_MISMATCH",422,"请使用参数的定义单位 "+target.unit,context);
    const beforeValue=target.overridden?target.base:null;
    if (old_value!==beforeValue) throw new Fault("OLD_VALUE_CONFLICT",409,"当前参数覆盖值与 old_value 不同",context);
    if (value===null && target.default_value===null) throw invalid("该参数没有可恢复的默认值");
    if (value===beforeValue) continue;
    if (!edits.has(node_id)) edits.set(node_id,{node_id,changes:[]});
    edits.get(node_id).changes.push({name:parameter,before:beforeValue,after:value,default_value:target.default_value,unit});
    candidates.get(node_id).parameters.find(p=>p.name===parameter).override=value;
  }
  if (!edits.size && basisDigest(model)===details.base_hash) throw new Fault("NO_CHANGES",422,"初值和参数均未改变");
  const memo={passed:udm.validOverrides,hits:0};
  for (const id of stamps.keys()) {
    const candidate=candidates.get(id)??appliedCandidate(model,id);
    const issues=await validateKinetics(projects,model,candidate,id,undefined,memo,signal);
    signal.throwIfAborted();
    if (issues.length) throw new Fault("INVALID_UDM",422,id+" · "+issues[0].message,{node_id:id,issues});
  }
  assertAccess?.();
  const current=projects.current(entry,args.project_id,args.expected_revision);
  if (basisDigest(current)!==details.base_hash) throw conflict();
  if (projects.latest.get(entry.sessionId)!==previous) throw new Fault("PROPOSAL_SUPERSEDED",409,"已生成另一条提案");
  udm.checkOverrideDrafts(entry,current,args.expected_generation,stamps);
  const p=projects.registerProposal(entry,current,{...details,combined_edit:true,generation:args.expected_generation,
    override_batch:[...edits.values()]},source);
  udm.batchSnapshots.set(p,{stamps});
  return p;
}
