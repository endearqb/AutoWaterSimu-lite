import React, { useEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import css from "./RunPanel.module.css";

type Request = (op:string,body:Record<string,unknown>)=>Promise<unknown>;
type Scenario = {scenario_id:string;name:string;source_revision:number};
type Diff = {field:string;before:unknown;after:unknown;nodes:string[]};
const labels = {equations:"方程与变量映射",parameters:"参数值",sources:"来源说明",inputs:"其他运行输入"};

export function SaveScenario({request,run}:{request:Request;run:{run_id:string;job_sha256:string}}) {
  const [name,rename] = useState(""), [status,report] = useState(""), [busy,working] = useState(false);
  return <details className={css.scenarios}><summary>保存命名工况</summary>
    <form onSubmit={async e=>{e.preventDefault(); working(true);
      try { const saved=await request("run-scenario-save",{run_id:run.run_id,job_sha256:run.job_sha256,name}) as Scenario;
        report("已保存「"+saved.name+"」"); }
      catch (e) { report(e instanceof Error ? e.message : String(e)); } finally {working(false);}
    }}>
      <label>工况名称<input value={name} maxLength={80} onChange={e=>{rename(e.target.value);report("");}}/></label>
      <Button size="sm" type="submit" disabled={busy||!name.trim()}>保存工况</Button>
      <output>{status}</output>
    </form>
  </details>;
}
function value(v:unknown) {
  if (v == null) return "无";
  if (typeof v === "object" && "effective" in v && "unit" in v && "default_value" in v && "override" in v) {
    return String(v.override ?? v.default_value) + " " + v.unit + (v.override == null ? "（定义）" : "（覆盖）");
  }
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}
export function RunScenarios({request,prepare,disabled}:{request:Request;prepare:(id:string,base?:string)=>void;disabled:boolean}) {
  const [list,setList] = useState<Scenario[]>([]), [id,select] = useState(""), [base,setBase] = useState("");
  const [diff,setDiff] = useState<Record<keyof typeof labels,Diff[]>|null>(null), [error,report]=useState("");
  const call=useRef(request); call.current=request;
  useEffect(()=>{let alive=true; call.current("run-scenarios",{}).then(data=>{if (alive) setList((data as {scenarios:Scenario[]}).scenarios);})
    .catch(e=>{if (alive) report(String(e.message));}); return ()=>{alive=false;};},[]);
  useEffect(()=>{let alive=true; setDiff(null);
    if (id && base && id!==base) call.current("run-scenario-compare",{base_scenario_id:base,scenario_id:id}).then(data=>{
      if (alive) setDiff(data as Record<keyof typeof labels,Diff[]>);}).catch(e=>{if (alive) report(String(e.message));});
    return ()=>{alive=false;};},[id,base]);
  const options=list.map(s=><option key={s.scenario_id} value={s.scenario_id}>{s.name} · r{s.source_revision}</option>);
  return <div className={css.scenarios}>
    {list.length ? <><label>命名工况<select aria-label="命名工况" value={id} onChange={e=>{select(e.target.value); report("");}}>
      <option value="">选择工况</option>{options}</select></label>
      {id && <><Button size="sm" disabled={disabled} onClick={()=>prepare(id,base && base!==id ? base : undefined)}>预检这个工况</Button>
        {list.length>1 && <label>对比基准<select aria-label="对比基准" value={base} onChange={e=>setBase(e.target.value)}><option value="">选择基准</option>{options}</select></label>}</>}
    </> : <p>在运行确认单或历史记录中保存命名工况。</p>}
    {diff && Object.entries(labels).map(([k,title])=>{const rows=diff[k as keyof typeof labels];
      return <details key={k}><summary>{title} · {rows.length} 项</summary>{rows.map((row,i)=><p key={i}>
        {row.field} · {row.nodes.length} 个对象<br/>{value(row.before)} → {value(row.after)}<br/>{row.nodes.join("、")}
      </p>)}</details>;})}
    {error && <p role="alert">{error}</p>}
  </div>;
}
