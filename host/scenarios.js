import fs from "node:fs";
import path from "node:path";
import { requireOpenLoop } from "../shared/document.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, Fault, writeJson } from "./projects.js";
import { checked, frozenByteLimit, jsonBytes, readBytes, readJSON, uuid } from "./run-files.js";

function frozenFile(dir, name, expected) {
  const bytes = readBytes(path.join(dir, name), frozenByteLimit);
  if (digest(bytes) !== expected) throw new Fault("ARTIFACT_INVALID",422,"冻结输入摘要不符 · " + name);
  try { return JSON.parse(bytes); }
  catch { throw new Fault("ARTIFACT_INVALID",422,"冻结输入无法解析 · " + name); }
}
export function readFrozen(dir, record) {
  return {model:frozenFile(dir,"model.snapshot.json",record.model_sha256), job:frozenFile(dir,"job.json",record.job_sha256),
    ...(record.reference_input_sha256 && {referenceInput:frozenFile(dir,"reference-input.json",record.reference_input_sha256)})};
}

// Each immutable scenario owns its reviewed model and compiled input, including continuation states.
export class Scenarios {
  constructor(projects) { this.projects = projects; }
  directory(entry) {
    const id = this.projects.catalog(entry).active;
    return path.join(path.dirname(this.projects.file(entry,id)), "scenarios");
  }
  list(entry) {
    const base = this.directory(entry);
    if (!fs.existsSync(base)) return [];
    return fs.readdirSync(checked(base)).filter(id => uuid.test(id)).map(id => this.info(entry,id))
      .sort((a,b) => a.created_at.localeCompare(b.created_at));
  }
  info(entry,id) {
    if (typeof id !== "string" || !uuid.test(id)) throw new Fault("SCENARIO_NOT_FOUND",404);
    const dir = path.join(this.directory(entry),id);
    if (!fs.existsSync(dir)) throw new Fault("SCENARIO_NOT_FOUND",404);
    const s = readJSON(path.join(checked(dir),"scenario.json"));
    if (s.scenario_id !== id || s.model_id !== this.projects.catalog(entry).active || s.owner !== entry.sessionId)
      throw new Fault("SCENARIO_NOT_FOUND",404);
    return s;
  }
  load(entry,id) {
    const info = this.info(entry,id);
    const frozen = readFrozen(path.join(this.directory(entry),id),info);
    requireOpenLoop(frozen.model);
    requireOpenLoop(frozen.job.payload);
    return {...frozen, info};
  }
  save(entry,name,record,frozen) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80 || /\p{Cc}/u.test(name))
      throw new Fault("INVALID_NAME",422,"工况名称需要 1–80 个可显示字符");
    name = name.trim();
    const existing = this.list(entry).find(row => row.name === name);
    if (existing) {
      if (existing.job_sha256 === record.job_sha256 && existing.model_sha256 === record.model_sha256) return existing;
      throw new Fault("SCENARIO_NAME_IN_USE",409,"该名称已有冻结工况，请另取名称");
    }
    const base = this.directory(entry);
    fs.mkdirSync(base,{recursive:true,mode:0o700});
    const stage = fs.mkdtempSync(path.join(checked(base),".saving-"));
    const info = {scenario_id:randomUUID(), name, model_id:frozen.model.project_id, owner:entry.sessionId,
      source_revision:frozen.model.revision, run_id:record.run_id, model_sha256:record.model_sha256,
      job_sha256:record.job_sha256, engine:record.engine, time_limit_sec:record.time_limit_sec, created_at:new Date().toISOString(),
      defaults:record.defaults ?? [],
      ...(record.weather_evaluation && {weather_evaluation:record.weather_evaluation}),
      ...(frozen.referenceInput && {reference_input_sha256:digest(jsonBytes(frozen.referenceInput))})};
    try {
      writeJson(path.join(stage,"model.snapshot.json"), frozen.model);
      writeJson(path.join(stage,"job.json"), frozen.job);
      if (frozen.referenceInput) writeJson(path.join(stage,"reference-input.json"), frozen.referenceInput);
      writeJson(path.join(stage,"scenario.json"), info);
      fs.renameSync(stage,path.join(base,info.scenario_id));
    } finally { fs.rmSync(stage,{recursive:true,force:true}); }
    return info;
  }
  compare(entry,baseId,targetId) {
    const base = this.load(entry,baseId), target = this.load(entry,targetId);
    return {base:base.info,target:target.info,...compareFrozen(base,target)};
  }
}
export function compareFrozen(base,target) {
  const diff = frozenDifferences(base.job.payload,target.job.payload,base.model.udm_workspace?.bindings,target.model.udm_workspace?.bindings);
  for (const field of ["engine","time_limit_sec"]) if (base.info[field] !== target.info[field])
    diff.inputs.push({field,before:base.info[field],after:target.info[field],nodes:["project"]});
  const from = base.job.metadata?.continuation ?? null, to = target.job.metadata?.continuation ?? null;
  if (!isDeepStrictEqual(from,to)) diff.inputs.push({field:"continuation",before:from,after:to,nodes:["project"]});
  return diff;
}

// Hashes on definitions include provenance. Compare the underlying frozen fields independently.
export function frozenDifferences(a,b,baseBindings={},targetBindings={}) {
  const groups = {equations:new Map(), parameters:new Map(), sources:new Map(), inputs:new Map()};
  function change(group,id,field,before,after) {
    if (isDeepStrictEqual(before,after)) return;
    const row = {field,before:before ?? null,after:after ?? null};
    const key = JSON.stringify(row), rows = groups[group];
    if (!rows.has(key)) rows.set(key,{...row,nodes:[]});
    rows.get(key).nodes.push(id);
  }
  const right = new Map(b.nodes.map(n => [n.node_id,n])), left = new Map(a.nodes.map(n => [n.node_id,n]));
  for (const id of new Set([...left.keys(),...right.keys()])) {
    const x = left.get(id), y = right.get(id);
    for (const key of ["node_type","is_inlet","is_outlet","initial_volume","volume_mode","initial_concentrations","asm1slim_parameters","asm1_parameters","asm3_parameters"])
      change("inputs",id,key,x?.[key],y?.[key]);
    const sx=x?.udm_model_snapshot, sy=y?.udm_model_snapshot;
    for (const key of ["components","processes"]) change("equations",id,key,sx?.[key],sy?.[key]);
    for (const key of ["definitions","time_conversion","conserve_mass"]) change("equations",id,key,sx?.meta?.[key],sy?.meta?.[key]);
    for (const key of ["description","source"]) change("sources",id,key,sx?.meta?.[key],sy?.meta?.[key]);
    change("equations",id,"variable_bindings",x?.udm_variable_bindings,y?.udm_variable_bindings);
    const px=new Map(sx?.parameters?.map(p=>[p.name,p])), py=new Map(sy?.parameters?.map(p=>[p.name,p]));
    for (const key of new Set([...px.keys(),...py.keys()])) {
      const values = (n,p,binding) => p && ({unit:p.unit, default_value:p.default_value,
        override:binding?.parameter_overrides?.[key] ?? n.udm_model_snapshot.parameter_overrides?.[key] ?? null,
        effective:n.udm_parameter_values[key]});
      change("parameters",id,key,values(x,px.get(key),baseBindings[id]),values(y,py.get(key),targetBindings[id]));
      change("sources",id,key,px.get(key)?.source,py.get(key)?.source);
    }
  }
  for (const key of ["job_type","parameters","time_segments","component_schema","edges","hydraulics","formula_transfers","runtime_options","metadata"])
    if (!isDeepStrictEqual(a[key],b[key])) {
      // Network inputs can include multi-year time series. Record their exact hashes in the comparison.
      const display = v => v == null || jsonBytes(v).length <= 1500 ? v : {sha256:digest(jsonBytes(v))};
      change("inputs","project",key,display(a[key]),display(b[key]));
    }
  return Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,[...rows.values()]]));
}
