// One schema for the standalone validators and the DSH tool description.
// Action-specific fields and model-dependent rules are checked by batch-table.
import { methods, runSeconds } from "./solver-settings.js";

export const batchLimits = Object.freeze({
  rows:64, columns:32, targets:512, metrics:32, pairs:512, request:256*1024,
  saved:10_240_000, seconds:86_400, staged:256*1024*1024, backup:256*1024*1024,
  page:32*1024, ttl:30*60*1000,
});
const string = {type:"string",minLength:1,maxLength:256,pattern:"^(?!__proto__$|constructor$|prototype$)(?=.*\\S)[^\\u0000-\\u001f\\u007f]+$"};
const id = {...string,maxLength:96};
const integer = {type:"integer",minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const number = {type:"number"};
const time = {...number,minimum:0};
const enumeration = (...items) => ({type:"string",enum:items});
const array = (items,maxItems,minItems=1) => ({type:"array",items,minItems,maxItems});
const record = (properties, required=[]) => ({type:"object",additionalProperties:false,properties,required});
const dictionary = (additionalProperties,maxProperties) => ({type:"object",propertyNames:id,minProperties:1,maxProperties,additionalProperties});
const uuid = {type:"string",format:"uuid"};
const timeout = {type:"integer",minimum:1,maximum:runSeconds.max};
const columns = array(record({
  id,kind:enumeration("initial","volume","flow_rate","edge_transform","udm_parameter","transfer_parameter","setting"),
  object_id:string,object_ids:array(string,batchLimits.targets),component:string,parameter:string,field:string,unit:string,
},["id","kind","unit"]),batchLimits.columns);
// The formal project editor addresses an override on exactly one reactor.
// A null old_value means no override, even if the default is numeric.
const nullable={oneOf:[number,{type:"null"}]};
export const parameterOverridesSchema=array(record({
  node_id:string,parameter:string,unit:string,old_value:nullable,value:nullable,
},["node_id","parameter","unit","old_value","value"]),32);
const rows = array(record({
  case_id:id,name:string,labels:array(string,32,0),
  values:array({oneOf:[number,enumeration("BASE","DEFAULT",...methods)]},batchLimits.columns),
},["case_id","values"]),batchLimits.rows);
const metrics = array(record({
  id,op:enumeration("point","final","peak","delta","mean","total_load","exceedance","quantile"),
  metric:enumeration("node","effluent","edge","load","transfer","inventory"),object_id:string,component:string,
  index:integer,time_h:time,from_h:time,to_h:time,threshold:number,p:{type:"number",minimum:0,maximum:1},
},["id","op","metric","object_id","component"]),batchLimits.metrics);
export const batchPlanSchema = record({
  columns,rows,name:string,label_keys:array(id,32,0),metrics,engine:enumeration("numpy"),time_limit_sec:timeout,
  input_checks:dictionary(record({sum:number,weighted_sum:number},["sum","weighted_sum"]),batchLimits.columns),
  source_sim_batch_id:uuid,
},["columns","rows"]);
export const batchInputSchema = record({
  action:enumeration("prepare","run","status","results","cancel"),project_id:string,request_id:uuid,
  expected_revision:integer,expected_generation:integer,plan:batchPlanSchema,
  sim_batch_id:uuid,plan_sha256:{type:"string",pattern:"^[0-9a-f]{64}$"},source_sim_batch_id:uuid,
  case_ids:array(id,batchLimits.rows),replacement_rows:rows,time_limit_sec:timeout,
  view:enumeration("summary","state","query"),metric_ids:array(id,batchLimits.metrics),metrics,
  node_ids:array(string,batchLimits.pairs),components:array(string,batchLimits.pairs),
  point:enumeration("final"),index:integer,time_h:time,include_volume:{type:"boolean"},
  limit:{type:"integer",minimum:1,maximum:500},cursor:uuid,
  detail:{oneOf:[{type:"boolean"},enumeration("cases","errors")]},name:string,labels:dictionary(string,32),
  target:enumeration("check","review","execution"),
},["action","project_id"]);

export const batchOutputSchema = {
  oneOf:[
    {type:"object",additionalProperties:true,required:["kind"],properties:{
      kind:{type:"string",const:"simulation_batch"},sim_batch_id:uuid,state:string,
      accepted:{type:"boolean"},terminal:{type:"boolean"},total:integer,sequence:integer,
      rows:array({type:"object",additionalProperties:true},500,0),
      returned_rows:integer,total_rows:integer,truncated:{type:"boolean"},next_cursor:{oneOf:[uuid,{type:"null"}]},
    }},
    {type:"object",additionalProperties:false,required:["error","detail"],properties:{
      error:string,detail:{type:"string"},context:{type:"object",additionalProperties:true},
    }},
  ],
};

// DSH uses required flags on children and a restricted JSON Schema vocabulary.
export function dshSchema({type,oneOf,items,properties,required,additionalProperties,enum:choices,const:value}) {
  if (oneOf) return {oneOf:oneOf.map(dshSchema)};
  if (items) return {type,items:dshSchema(items)};
  if (type!=="object") return {type,...(choices && {enum:choices}),...(value !== undefined && {const:value})};
  return {type,additionalProperties:!!additionalProperties,properties:Object.fromEntries(
    Object.entries(properties ?? {}).map(([key,v])=>[key,{...dshSchema(v),...(required?.includes(key) && {required:true})}]))};
}

export function batchDescription() {
  return "同一基准下两个或更多独立工况用整表试算，不改项目。单工况或逐个批准用 aw_run，前后依赖用 aw-long-run。"+
      "project_id 取概览，prepare、run、cancel 每个新请求给一个 UUID request_id，原样重传复用。"+
      "仅预检用 prepare，要求运行用 run，传 expected_revision、expected_generation 和 plan。"+
      "plan.columns 每列给 id、kind、object_id 或 object_ids、unit 和对应 component、parameter 或 field；rows 每行给 case_id 及同序完整 values，BASE 保持基准，UDM 参数 DEFAULT 清掉覆盖。脚本制表同时给 input_checks。最多 64 行、32 列、512 目标、256 KiB。"+
      "plan.metrics 可预声明，详见 aw-run-compare。预检后按 sim_batch_id 和 plan_sha256 运行。需批准时整批一次。"+
      "checking 时按 suggested_check_after_s 用编号查 status。prepared 且用户要求运行时用新 request_id、原编号和摘要申请 run。仅 accepted=true 后等后台通知，不轮询。"+
      "status 可省略 sim_batch_id 列近期批次，带编号查进度，detail=errors 或 cases 定位。"+
      "results 整批取数，view=summary 读声明指标，state 读指定节点组分末态，query 传 metrics 补查。保持条件用 next_cursor 翻页。"+
      "cancel 的 target 为 check、review（加 plan_sha256）或 execution。只用计算批次编号，不接受单跑或项目批次编号。";
}
