import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { Props } from "./ResultCard";
import { useQuery, query } from "./resultData";
import { fmt, hours } from "./resultFormat";
import css from "./WindowStatistics.module.css";

type Cut = { time_h:number; left_index:number; right_index:number; interpolated:boolean; value:number|null };
export type WindowResult = {
  selection: { saved_points:number; coverage_h:number; unit:string; start:Cut; end:Cut; from_h:number; to_h:number };
  rows: { statistic:"mean"|"total_load"|"exceedance"|"quantile"; value:number|null; unit:string; reason?:string;
    numerator?:number; denominator?:number; weight_unit?:string; threshold?:number; count?:number|null;
    samples?:number; p?:number; starts_above?:boolean|null; ends_above?:boolean|null }[];
};
const reasons:Record<string,string> = {
  INTENSIVE_QUANTITY:"强度量不计负荷", NO_FLOW_PATH:"该节点没有负荷路径",
  NO_COVERAGE:"缺少连续读数", ZERO_DURATION:"单点无时长", ZERO_FLOW:"流量为零", NO_SAMPLES:"窗内没有有效保存点",
};
const position=(v:Cut)=>v.interpolated ? "点 "+v.left_index+"–"+v.right_index+" 插值" : "点 "+v.left_index;

export function StatisticRows({result:value,metric}:{result:WindowResult;metric:string|null}) {
  const s=value.selection;
  return <>
      {value.rows.map(r=><div className={css.stat} key={r.statistic}>
        <span>{{mean:metric==="node"?"时间加权均值":"流量加权均值",total_load:"累计负荷",
          exceedance:"超过 "+fmt(r.threshold)+" "+s.unit,quantile:"P"+fmt((r.p ?? 0)*100,6)}[r.statistic]}</span>
        <strong title={r.value?.toString()}>{r.value===null ? reasons[r.reason ?? ""] ?? "无读数" :
          fmt(r.value,7)+" "+r.unit+(r.count!=null?" · "+r.count+" 次":"")}</strong>
        {r.statistic==="mean" && <small>总权重 {fmt(r.denominator,7)} {r.weight_unit} · 梯形积分</small>}
        {r.statistic==="quantile" && <small>{r.samples} 个有效保存点等权</small>}
      </div>)}
  </>;
}

export default function WindowStatistics({request,focus,frame,runA,hashes,component,win}:Props) {
  const f=frame.frame, metric=focus.type==="edge" ? "edge" : focus.metric;
  const object_id=focus.type==="node" ? focus.node.id : focus.edge.id;
  const [lower,upper]=win ?? [f.start_h,f.end_h];
  const [from,changeFrom]=useState(String(lower)), [to,changeTo]=useState(String(upper));
  const [threshold,changeThreshold]=useState(""), [percent,changePercent]=useState("95");
  const [args,apply]=useState({from_h:lower,to_h:upper,threshold:"",p:.95});
  const validTime=from!=="" && to!=="" && +from>=f.start_h && +to<=f.end_h && +from<=+to;
  const validP=percent!=="" && +percent>=0 && +percent<=100;
  const dirty=!validTime || !validP || +from!==args.from_h || +to!==args.to_h || threshold!==args.threshold || +percent/100!==args.p;
  const load=f.quantity_class!=="intensive" && metric!=="node";
  const {value,loading,error}=useQuery<WindowResult>(request,"run-result",query({
    mode:"aggregate", run_id:runA, expected_hash:hashes.expected_hash, metric, object_id, component, ...args,
    threshold:args.threshold==="" ? undefined : Number(args.threshold),
    statistics:["mean",...(load?["total_load"]:[]),...(args.threshold!==""?["exceedance"]:[]),"quantile"],
  }));
  const s=value?.selection;
  return <div className={css.pane}>
    <form className={css.fields} onSubmit={e=>{
      e.preventDefault();
      if (validTime && validP) apply({from_h:+from,to_h:+to,threshold,p:+percent/100});
    }}>
      <label>起点 (h)<input type="number" step="any" required min={f.start_h} max={f.end_h} value={from} onChange={e=>changeFrom(e.target.value)}/></label>
      <label>终点 (h)<input type="number" step="any" required min={f.start_h} max={f.end_h} value={to} onChange={e=>changeTo(e.target.value)}/></label>
      <label>超限阈值 ({f.unit})<input type="number" step="any" placeholder="可选" value={threshold} onChange={e=>changeThreshold(e.target.value)}/></label>
      <label>百分位 (%)<input type="number" required step="any" min="0" max="100" value={percent} onChange={e=>changePercent(e.target.value)}/></label>
      <Button size="sm" variant="primary" type="submit" disabled={!validTime || !validP || loading}>计算统计</Button>
      {(!validTime || !validP) && <span role="alert">{validTime ? "百分位须为 0–100" :
        "起点和终点须按顺序落在 "+fmt(f.start_h)+"–"+hours(f.end_h)+" 内"}</span>}
    </form>
    {loading && <p role="status">读取全部保存点…</p>}
    {error && <p role="alert">{error}</p>}
    {s && value && <section aria-label="时间窗统计" aria-live="polite">
      <strong>{component} · {fmt(s.from_h,7)}–{hours(s.to_h)}{dirty && "（上次计算）"}</strong>
      <div>{s.saved_points} 个原始点 · 连续读数覆盖 {hours(s.coverage_h)}</div>
      <StatisticRows result={value} metric={metric}/>
      <details><summary>边界读数</summary>
        {[s.start,s.end].map((v,i)=><div key={i}>{hours(v.time_h)} · {position(v)} · {fmt(v.value,7)} {s.unit}</div>)}
      </details>
      {f.quantity_class==="intensive" && <p>强度量不计入负荷或库存。</p>}
    </section>}
  </div>;
}
