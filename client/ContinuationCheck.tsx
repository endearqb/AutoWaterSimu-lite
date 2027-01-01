import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { useQuery, type Request } from "./resultData";
import { numText } from "./readable";
import css from "./RunPanel.module.css";

type Check = {
  status: "matched" | "mismatch" | "seed_only" | "unverified";
  parent: { time_h: number };
  roundoff: { count: number };
  inlets: { node_id: string; absolute_h: number }[];
  continuation?: { seeded_nodes?: number; kept_nodes?: string[]; kept_components?: string[] };
  issues: { code: string; hint: string; detail?: string; node_id?: string; column?: string; field?: string;
    unit?: string; slice_h?: number; run_h?: number; parent?: string|number; child?: string|number; parent_h?: number; child_h?: number }[];
  issue_count: number;
};

const show=(v?:number|string)=>typeof v==="number" ? numText(v) : v ?? "默认";

export default function ContinuationCheck({model, generation, runId, points, busy, request, prepare}: {
  model: {project_id:string; revision:number}; generation:number; runId:string; points:number; busy:boolean; request:Request;
  prepare: (parent:{run_id:string;index:number;mode:"seed"|"continue"})=>void;
}) {
  const [point,select]=useState(String(points-1));
  const [seed,setSeed]=useState(false);
  const [check,refresh]=useState(0);
  const index=Number(point);
  const valid=point!=="" && Number.isInteger(index) && index>=0 && index<points;
  const mode=seed ? "seed" : "continue";
  const {value:r,loading,error}=useQuery<Check>(request,"run-check-continuation",valid && check ? {
    model_id:model.project_id,expected_revision:model.revision,expected_generation:generation,
    parent_run_id:runId,parent_index:index,parent_mode:mode,
  }:null,{verification:check});
  return <>
    <label>父保存点 <input aria-label="父保存点" type="number" min={0} max={points-1}
      value={point} aria-invalid={!valid} onChange={e=>{select(e.target.value);refresh(0);}}/></label>
    <select aria-label="继承方式" value={mode} onChange={e=>{setSeed(e.target.value==="seed");refresh(0);}}>
      <option value="continue">严格续算</option><option value="seed">仅继承初值</option>
    </select>
    <Button size="sm" disabled={!valid || loading || busy} onClick={()=>refresh(n=>n+1)}>检查衔接</Button>
    <Button data-dsh-control variant="outline" size="sm" disabled={busy || !valid || loading}
      onClick={()=>prepare({run_id:runId,index,mode})}>{seed ? "预检初值继承" : "预检续算"}</Button>
    {!valid && <span role="alert">请选择 0–{points-1} 的整数保存点</span>}
    {loading && <span role="status">正在核对父段…</span>}
    {error && <span className={css.linkCheck} role="alert">{error}</span>}
    {r && <div className={css.linkCheck} role="status">
      <strong>{{matched:"同工况衔接通过",mismatch:"衔接不一致",unverified:"来源待核",seed_only:"仅继承初值，无法作为整跑对照"}[r.status]}</strong>
      {" · 父段 "+numText(r.parent.time_h)+" h"}
      {r.inlets.map(n=><div key={n.node_id}>{n.node_id} · 原表 {numText(n.absolute_h)} h</div>)}
      {!!r.roundoff.count && <div>负尾差归零 {r.roundoff.count} 项</div>}
      {r.continuation?.seeded_nodes!=null && <div>继承 {r.continuation.seeded_nodes} 个内部节点，其余使用当前模型的初值。
        {r.continuation.kept_nodes?.length ? "保留节点 "+r.continuation.kept_nodes.join("、") : ""}
        {r.continuation.kept_components?.length ? " 保留组分 "+r.continuation.kept_components.join("、") : ""}</div>}
      {r.issues.map((v,i)=><div key={i}>
        {[v.node_id,v.column,v.field,v.detail,v.hint].filter(Boolean).join(" · ")}
        {(v.parent!=null || v.child!=null) && "（父 "+show(v.parent)+" → 子 "+show(v.child)+" "+(v.unit ?? "")+"）"}
        {v.slice_h!=null && "（切片 "+numText(v.slice_h)+" h，运行 "+numText(v.run_h)+" h）"}
        {v.parent_h!=null && "（父 "+numText(v.parent_h)+" → 子 "+numText(v.child_h)+" h）"}
      </div>)}
      {r.issue_count>r.issues.length && <div>共 {r.issue_count} 项，已列出前 {r.issues.length} 项</div>}
    </div>}
  </>;
}
