import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { useQuery, type Request } from "./resultData";
import type { BatchItem } from "./runPages";
import CopyText from "./CopyText";
import css from "./BatchProgress.module.css";

const labels:Record<string,string>={checking:"预检中",prepared:"待确认",awaiting_user:"待确认",starting:"正在启动",
  pending:"等待中",preparing:"准备中",running:"计算中",stopping:"正在停止",cancelled:"已取消",succeeded:"已完成",
  rejected:"已拒绝",partial:"部分完成",check_failed:"预检失败",expired:"已过期",stale:"已失效",replaced:"已替换",
  timed_out:"超时",interrupted:"已中断",skipped:"已跳过",failed:"失败",unavailable:"记录损坏"};
export function tally({counts,total}:BatchItem) {
  const ok=counts.succeeded??0;
  const bad=["failed","timed_out","interrupted"].reduce((n,k)=>n+(counts[k]??0),0);
  return {ok,bad,done:ok+bad,off:total-ok-bad};
}
type Detail=BatchItem & {
  plan_sha256?:string;
  plan?:{columns:{id:string;unit:string;object_id?:string;object_ids?:string[];parameter?:string;component?:string;field?:string;kind:string}[];
    rows:{case_id:string;name?:string;values:(string|number)[]}[]};
  base?:{revision:number};
  first_error?:{message:string;case_id?:string};
  budget?:{saved_values:number;time_limit_sec:number;backup_warning:boolean};
  rows:{status:string;run_id?:string;error?:{code:string}}[];
};
export const batchState=(state:string)=>labels[state]??state;
type Props={request:Request;id:string;select:(id:string)=>void;generation:number;active:BatchItem[];completed:BatchItem[];
  history:boolean;dismiss:(id:string)=>void;onResult?:(id:string)=>void};
function Summary({batch:b}:{batch:BatchItem}){
  if (b.error) return <>批次记录不可用 · {b.sim_batch_id.slice(0,8)}</>;
  const {done,bad}=tally(b);
  return <>{b.name || "批量试算"} · {batchState(b.state)} · {b.accepted?done:b.checked_rows??0}/{b.total}
    {bad>0 && <> · {bad} 行异常</>}
    {b.remaining_ms!=null && <> · 预计剩余 {Math.ceil(b.remaining_ms/1000)} 秒</>}</>;
}

export function BatchProgress({request,generation,history,active,completed,dismiss,onResult,id,select}:Props) {
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const [page,setPage]=useState(1);
  const list=useQuery<{batches:BatchItem[]}>(request,"run-batches",history?{}:null,{verification:completed.length});
  const current=active.find(b=>b.sim_batch_id===id);
  const detail=useQuery<Detail>(request,"run-batch",id?{sim_batch_id:id}:null,
    {keep:true,serialScope:id,verification:current?.sequence??-1});
  const data=detail.value?.sim_batch_id===id?detail.value:null;
  const preview=data && ["prepared","awaiting_user"].includes(data.state);
  async function decide(decision:string){
    if (pending || !data) return;
    setPending(true);
    setError("");
    try {
      const base={expected_generation:generation,sim_batch_id:id};
      if (decision==="stop") await request("run-batch-stop",base);
      else await request("run-batch-decision",{...base,plan_sha256:data.plan_sha256,decision});
      select("");
    } catch (e) {setError(e instanceof Error?e.message:String(e));}
    finally {setPending(false);}
  }
  const batches=new Map([...active,...completed].map(b=>[b.sim_batch_id,b]));
  if (history) for (const b of list.value?.batches??[])
    if (!batches.has(b.sim_batch_id)) batches.set(b.sim_batch_id,b);
  if (!batches.size && !id && !(history && list.error)) return null;
  return <section className={css.panel} aria-label="批量试算">
    {id?<><div className={css.line}><strong>工况表</strong><CopyText text={id} label="批次编号"/>
      <Button size="sm" variant="ghost" onClick={()=>select("")}>返回</Button></div>
      {data && <><div role="status"><Summary batch={current??data}/>{data.base && <> · 基准 r{data.base.revision}</>}</div>
        {data.budget && <small>共 {data.budget.saved_values.toLocaleString()} 个保存值 · 超时上限合计 {data.budget.time_limit_sec} 秒
          {data.budget.backup_warning && " · 预计超出备份上限"}</small>}
        {data.first_error && <div role="alert">{data.first_error.case_id} {data.first_error.message}</div>}
        {data.plan && <div className={css.scroll} tabIndex={0} aria-label="各行输入和运行状态"><table><thead><tr><th>工况</th>
          {data.plan.columns.map(c=><th key={c.id}>{c.id} · {c.unit}<small>{c.object_id??c.object_ids?.join("、")} · {c.parameter??c.component??c.field??c.kind}</small></th>)}
          <th>状态</th></tr></thead><tbody>{data.plan.rows.map((r,i)=>{
            const row=data.rows[i];
            return <tr key={r.case_id}><td>{r.case_id} {r.name}</td>{r.values.map((v,j)=><td key={j}>{v}</td>)}
              <td>{row?.run_id && row.status==="succeeded" && onResult ?
                <Button size="sm" onClick={()=>onResult(row.run_id!)}>查看结果</Button> :
                row?batchState(row.status):"待运行"} {row?.error?.code}</td></tr>;
          })}</tbody></table></div>}
        <div className={css.line}>
          {preview && <><Button size="sm" disabled={pending} onClick={()=>void decide("reject")}>拒绝</Button>
            <Button variant="primary" size="sm" disabled={pending} onClick={()=>void decide("approve")}>确认运行整批</Button></>}
          {!preview && !data.terminal && <Button size="sm" disabled={pending || data.state==="stopping"} onClick={()=>void decide("stop")}>
            {data.accepted?"停止整批":"取消预检"}</Button>}
        </div></>}
      {(error||detail.error) && <div role="alert">{error||detail.error}</div>}</> :
      <>{[...batches.values()].slice(0,20*page).map(b=><div key={b.sim_batch_id} className={css.line}>
        <button type="button" className={css.chip} onClick={()=>{select(b.sim_batch_id);setError("");}}>
          <Summary batch={b}/>{b.current_case_id && <> · {b.current_case_id}</>}</button>
        {!history && b.terminal && <Button size="sm" variant="ghost" onClick={()=>dismiss(b.sim_batch_id)}>知道了</Button>}
      </div>)}
      {batches.size>20*page && <Button size="sm" onClick={()=>setPage(page+1)}>加载更早批次</Button>}
      {history && list.error && <div role="alert">{list.error}</div>}</>}
  </section>;
}
