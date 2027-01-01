import validators from "../lib/contracts.cjs";
import { batchLimits as limits } from "../shared/batch-schema.js";
import { defaultSettings, methods } from "../shared/solver-settings.js";
import { componentFields, editDocument, Fault, inventoryProject, lookupField, ownValue, setField } from "../shared/document.js";
import { appliedCandidate } from "./udm.js";
import { digest } from "./projects.js";

const fail = (message, context) => { throw new Fault("INVALID_INPUT",422,message,context); };
export function bound(field, actual, limit) {
  if (actual>limit) fail(field+" 为 "+actual+"，上限 "+limit+"，请拆分工况表或缩小选择范围",{field,actual,limit});
}
export function unique(items, field, key = x=>x) {
  const seen = new Set();
  for (const item of items) {
    const id=key(item);
    if (seen.has(id)) fail(field+" 重复 · "+id,{field,[field]:id});
    seen.add(id);
  }
}
function checkShape(test, input) {
  if (test(input)) return;
  const {instancePath,keyword,params,message}=test.errors[0], parts=instancePath.split("/").slice(1);
  const field=parts.at(-1) ?? params.additionalProperty ?? params.missingProperty ?? "request";
  const p=input?.plan ?? input;
  const row=parts.indexOf("rows"), col=parts.indexOf("columns"), v=parts.indexOf("values");
  const case_id=row<0 ? undefined : p?.rows?.[parts[row+1]]?.case_id;
  const column_id=col>=0 ? p?.columns?.[parts[col+1]]?.id : v>=0 ? p?.columns?.[parts[v+1]]?.id : undefined;
  const context={field,...(typeof case_id==="string" && {case_id}),...(typeof column_id==="string" && {column_id})};
  if (keyword==="maxItems") bound(field,parts.reduce((o,k)=>o[k],input).length,params.limit);
  fail((instancePath || field)+" · "+message,context);
}
function fields(obj,required,optional=[]) {
  for (const field of required) if (!Object.hasOwn(obj,field)) fail("缺少 "+field,{field});
  for (const field of Object.keys(obj)) if (!required.includes(field) && !optional.includes(field))
    fail("当前操作不接受 "+field,{field});
}
function points(obj,required=false) {
  const count=["index","time_h","point"].filter(k=>Object.hasOwn(obj,k)).length;
  if (count>1 || (required && !count)) fail("只能指定一个保存点");
}
export function validateMetrics(metrics) {
  unique(metrics,"metric_id",m=>m.id);
  for (const m of metrics) {
    const window=["delta","mean","total_load","exceedance","quantile"].includes(m.op) ||
      (m.op==="peak" && (m.from_h!==undefined || m.to_h!==undefined));
    const extra=m.op==="exceedance"?["threshold"]:m.op==="quantile"?["p"]:[];
    fields(m,["id","metric","object_id","op","component",...(window?["from_h","to_h"]:[]),...extra],
      m.op==="point"?["index","time_h"]:[]);
    if (m.op==="point") points(m,true);
    if (window && !(m.from_h<m.to_h)) fail(m.id+" 需要 from_h < to_h");
    if ((m.metric==="inventory" && !["point","final","delta"].includes(m.op)) ||
        (["mean","quantile","exceedance"].includes(m.op) && !["node","effluent","edge"].includes(m.metric)) ||
        (m.op==="total_load" && !["effluent","edge"].includes(m.metric))) fail(m.id+" · 指标不支持此操作");
  }
}

export function validateBatch(args) {
  bound("request_bytes",Buffer.byteLength(JSON.stringify(args) ?? ""),limits.request);
  checkShape(validators.batch_input,args);
  const {action,sim_batch_id,case_ids,detail,target}=args;
  const base=["action","project_id"], write=[...base,"request_id"], rev=["expected_revision","expected_generation"];
  const page=["limit","cursor"], filters=["name","labels"];
  if (case_ids) unique(case_ids,"case_id");
  if (action==="prepare" || (action==="run" && args.plan)) {
    fields(args,[...write,...rev,"plan"]);
  } else if (action==="run" && args.source_sim_batch_id) {
    fields(args,[...write,...rev,"source_sim_batch_id","case_ids"],["replacement_rows","time_limit_sec"]);
    if (args.replacement_rows) {
      unique(args.replacement_rows,"case_id",r=>r.case_id);
      for (const r of args.replacement_rows) if (!case_ids.includes(r.case_id)) fail("只能替换选定的整行",{case_id:r.case_id});
    }
  } else if (action==="run") {
    fields(args,[...write,"sim_batch_id","plan_sha256"]);
  } else if (action==="cancel") {
    fields(args,[...write,"sim_batch_id","target",...(target==="review"?["plan_sha256"]:[])]);
  } else if (action==="status") {
    if (!sim_batch_id) fields(args,base,[...page,...filters]);
    else if (detail===undefined) fields(args,[...base,"sim_batch_id"]);
    else {
      if (typeof detail!=="string") fail("detail 取 cases 或 errors");
      fields(args,[...base,"sim_batch_id","detail"],[...page,...filters,"case_ids"]);
    }
  } else {
    if (detail!==undefined && typeof detail!=="boolean") fail("结果明细 detail 应为布尔值");
    const required=[...base,"sim_batch_id"], optional=[...page,"case_ids","view","detail"];
    if (args.view==="query") {
      fields(args,[...required,"metrics"],optional);
      validateMetrics(args.metrics);
    } else if (args.view==="state") {
      fields(args,[...required,"node_ids","components"],[...optional,"point","time_h","index","include_volume"]);
      points(args);
      unique(args.node_ids,"node_id");
      unique(args.components,"component");
      bound("state_pairs",args.node_ids.length*args.components.length,limits.pairs);
    } else {
      fields(args,required,[...optional,"metric_ids"]);
      if (args.metric_ids) unique(args.metric_ids,"metric_id");
    }
  }
}

// Canonical key order, original array order. JSON numbers keep their full precision.
export function contentHash(value) {
  return digest(JSON.stringify(value,(_key,x)=>x && typeof x==="object" && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])) : x));
}

export function columnSummary(plan) {
  const {columns,rows,input_checks:checks={}}=plan;
  for (const key of Object.keys(checks)) if (!columns.some(c=>c.id===key)) fail("核对表中的列不存在",{column_id:key});
  return Object.fromEntries(columns.map(({id},j)=>{
    let sum=0,weighted_sum=0,absolute=0,weightedAbsolute=0,base_count=0,default_count=0;
    const numbers=[];
    rows.forEach(({values},i)=>{
      const n=values[j];
      if (n==="BASE") base_count++;
      if (n==="DEFAULT") default_count++;
      if (typeof n!=="number") return;
      numbers.push(n);
      sum+=n; absolute+=Math.abs(n);
      weighted_sum+=(i+1)*n; weightedAbsolute+=(i+1)*Math.abs(n);
    });
    const expected=ownValue(checks,id);
    if (![sum,weighted_sum,absolute,weightedAbsolute].every(Number.isFinite)) fail(id+" 累加溢出",{column_id:id});
    if (expected && (Math.abs(expected.sum-sum)>absolute*1e-12 ||
      Math.abs(expected.weighted_sum-weighted_sum)>weightedAbsolute*1e-12))
      throw new Fault("INPUT_CHECK_MISMATCH",422,id+" 合计不符，请核对来源表与行序",{column_id:id,sum,weighted_sum});
    return [id,{min:numbers.length?Math.min(...numbers):null,max:numbers.length?Math.max(...numbers):null,
      sum,weighted_sum,base_count,default_count}];
  }));
}

const settingUnits={hours:"h",steps_per_hour:"1/h",tolerance:"1",solver_method:"1",max_step_h:"h"};
const extraByKind={initial:["component"],volume:[],flow_rate:[],edge_transform:["component","field"],
  udm_parameter:["parameter"],transfer_parameter:["parameter"],setting:["field"]};

export function resolveTarget(model,c,object_id,cache) {
  const {kind,field,parameter,component}=c,g=model.editor;
  if (kind==="setting") {
    if (object_id!=="project" || c.object_ids || !Object.hasOwn(settingUnits,field)) fail("项目设置必须指定 project 和有效字段");
    const base=g.metadata?.calculationParameters?.[field] ?? defaultSettings(model.model_family)[field];
    return {unit:settingUnits[field],base:base??null};
  }
  if (kind==="udm_parameter") {
    if (!cache.has(object_id)) cache.set(object_id,appliedCandidate(model,object_id));
    const param=cache.get(object_id)?.parameters.find(p=>p.name===parameter);
    if (!param) fail("找不到已绑定的参数 "+parameter);
    const {model_id,version,hash}=model.udm_workspace.bindings[object_id];
    return {unit:param.unit,base:param.override ?? param.default_value ?? null,default_value:param.default_value??null,
      overridden:param.override!=null,definition:{model_id,version,hash}};
  }
  if (kind==="transfer_parameter") {
    const edge=g.edges.find(e=>e.id===object_id)?.data;
    if (edge?.kind!=="transfer" || !ownValue(g.metadata?.transfer_groups,edge.group)?.edge_parameters.includes(parameter) ||
        !Object.hasOwn(edge.parameters,parameter)) fail("找不到传质实例参数 "+parameter);
    const unit=ownValue(ownValue(g.metadata?.transfer_display,edge.group)?.units,parameter);
    if (!unit) fail("该传质实例键缺少可核验的单位，请先补齐定义的单位");
    return {unit,base:edge.parameters[parameter],group:edge.group};
  }
  if (kind==="edge_transform" && !["a","b"].includes(field)) fail("水力边变换字段须为 a 或 b");
  const ref={object_type:["flow_rate","edge_transform"].includes(kind)?"edge":"node",object_id,
    field:kind==="initial"?"concentration":field??kind,...(component && {component})};
  const {entity,unit,value}=lookupField(g,ref);
  if (kind==="flow_rate" && (entity.data?.flow_rule ?? "fixed")!=="fixed") fail("只能写入固定水力边");
  if (kind==="volume" && ["input","output"].includes(entity.type)) fail("只能修改内部节点的容积");
  if (kind==="initial" && entity.forcing) fail("时序进水覆盖了该初值");
  const base=value??(kind==="edge_transform"?(field==="a"?1:0):kind==="volume" && inventoryProject(g)?1:null);
  return {unit,base,ref};
}

export function expandTable(model,plan) {
  checkShape(validators.batch_plan,plan);
  const {columns,rows,label_keys=[]}=plan;
  unique(columns,"column_id",c=>c.id);
  unique(rows,"case_id",r=>r.case_id);
  unique(label_keys,"label_key");
  validateMetrics(plan.metrics??[]);
  bound("expanded_targets",columns.reduce((n,c)=>n+(c.object_ids?.length??1),0),limits.targets);
  for (const {case_id,values,labels=[]} of rows) {
    if (values.length!==columns.length || labels.length!==label_keys.length) fail("行值或标签数量不匹配",{case_id});
    for (const [i,v] of values.entries()) {
      const c=columns[i];
      if (v==="BASE" || (v==="DEFAULT" && c.kind==="udm_parameter")) continue;
      if (c.field==="solver_method" ? !methods.includes(v) : !Number.isFinite(v))
        fail("单元格应为适用的有限数值、设置枚举或保留值",{case_id,column_id:c.id});
    }
  }
  const column_summary=columnSummary(plan);
  const targets=[],seen=new Map(),cache=new Map();
  for (const [index,c] of columns.entries()) {
    const ids=c.object_ids??[c.object_id];
    let signature;
    for (const object_id of ids) {
      const context={column_id:c.id,object_id,field:c.field??c.parameter??c.kind};
      try {
        fields(c,["id","kind","unit",c.object_ids?"object_ids":"object_id",...extraByKind[c.kind]]);
        const key=JSON.stringify([object_id,c.kind,c.field,c.component,c.parameter]);
        if (seen.has(key)) fail("同一目标被重复写入",{column_ids:[seen.get(key),c.id]});
        seen.set(key,c.id);
        const target=resolveTarget(model,c,object_id,cache);
        if (c.unit!==target.unit) fail("单位不匹配，应使用 "+target.unit,{unit:target.unit});
        const match=JSON.stringify([target.definition,target.group]);
        if (signature && signature!==match) fail("集合内的绑定版本或计量依据不同");
        signature=match;
        targets.push({index,column_id:c.id,object_id,...target});
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
        throw new Fault(e.code,e.status,c.id+" · "+object_id+" · "+e.message,{...e.context,...context});
      }
    }
  }
  return {columns,targets,column_summary};
}

export function applyRow(base,table,row) {
  const model=structuredClone(base);
  // Conversions happen in compileJob after the entire row has been applied.
  for (const t of table.targets) {
    const c=table.columns[t.index], v=row.values[t.index];
    try {
      if (v==="BASE") {
        if (t.base===null || t.base==="") fail("基准没有有效值");
        continue;
      }
      if (c.kind==="setting") editDocument(model,{kind:"setting",key:c.field,value:v});
      else if (c.kind==="udm_parameter") {
        const overrides=model.udm_workspace.bindings[t.object_id].parameter_overrides;
        if (v==="DEFAULT") {
          if (!Number.isFinite(t.default_value)) fail("定义缺少默认值");
          delete overrides[c.parameter];
        } else overrides[c.parameter]=v;
      } else if (c.kind==="transfer_parameter") {
        model.editor.edges.find(e=>e.id===t.object_id).data.parameters[c.parameter]=v;
      } else {
        if (c.kind==="volume" && v<=0) fail("容积必须大于零");
        setField(model.editor,{...t.ref,unit:c.unit,value:v});
      }
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      throw new Fault(e.code,e.status,e.message,{...e.context,case_id:row.case_id,column_id:c.id,object_id:t.object_id,field:c.field??c.kind});
    }
  }
  return model;
}

// Independent of run/project identity and of the order of assignment operations.
export function effectiveInputHash(model,job) {
  const {simulation_input_id:_id,process_graph_id:_graph,process_graph_version:_revision,...payload}=job.payload;
  const bindings=Object.entries(model.udm_workspace?.bindings??{}).map(([node,b])=>[node,
    {model_id:b.model_id,version:b.version,hash:b.hash,variable_bindings:b.variable_bindings,parameter_overrides:b.parameter_overrides}]);
  const {plugin_version:_plugin,...engine}=job.metadata;
  return contentHash({version:1,payload,bindings:Object.fromEntries(bindings),engine,
    components:componentFields(model.editor).map(({label:_label,...rest})=>rest)});
}
