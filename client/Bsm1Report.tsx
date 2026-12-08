// Open-loop BSM1 steady state against the IWA appendix 4 reference values.
import React from "react";
import { fmt } from "./resultFormat";
import css from "./Bsm1Report.module.css";

type Row = { location: string; metric: string; unit: string; value: number | null; reference: number; passed: boolean };
export type BenchmarkResult = { rows: Row[]; benchmark: {
  time_h: number; points: number; matched: number; total: number; stable: boolean; standard_inputs: boolean; passed: boolean;
  trajectory?: {passed:boolean;complete:boolean;settings_match:boolean;values:number;points:number;max_limit_fraction:number;first_error?:{role:string;component:string;time_h:number}|null;reference_run_id:string};
  transport?: {passed:boolean;interfaces:number;flux_series:number;flux_values:number;max_residual:{inventory_g_h:number};first_error?:{edge?:string;node?:string;component?:string;time_h:number}|null};
  evaluation?:{differences:string[]};
  drift: { max_percent_of_tolerance: number } | null;
} };
const places: Record<string, string> = { effluent: "上清出水", underflow: "底流" };

export function Bsm1Report({ result }: { result: BenchmarkResult }) {
  const { rows, benchmark: b } = result;
  const effluent = rows.filter(r => r.location === "effluent" && ["S_NH", "TSS"].includes(r.metric));
  return <section className={css.report} aria-label="BSM1 开环稳态核对">
    <h4 className={css.head}><span>BSM1 开环稳态 · IWA 附录 4</span>
      <em data-ok={b.passed || undefined}>{b.passed ? "✓ 验收通过" : "✕ 未满足验收条件"}</em></h4>
    <div className={css.tiles}>{effluent.map(r => <div key={r.metric}>
      <small>上清{r.metric === "S_NH" ? "氨氮" : "悬浮固体"}</small><b>{fmt(r.value, 5)}</b>
      <span>参考 {r.reference} {r.unit} · {r.passed ? "符合" : "超限"}</span></div>)}</div>
    <p className={css.note}>{b.time_h / 24} 天 · {b.points} 个保存点 · {b.standard_inputs ? "标准输入" : "已调整输入"} ·{" "}
      {b.drift ? "最后 24 h 最大漂移为容差的 " + fmt(b.drift.max_percent_of_tolerance, 3) + "%" + (b.stable ? "" : "（超限）") : "最后 24 h 漂移尚不可核对"}</p>
    {b.trajectory && <div className={css.note}>
      <p>模板全轨迹{b.trajectory.passed ? "通过" : "未通过"} · {b.trajectory.values} 个节点读数
        {!b.trajectory.complete && " · 需要 0–2400 h 的逐小时数据"}
        {!b.trajectory.settings_match && " · 请核对积分方法、容差与步长上限"}
        {b.trajectory.first_error && ` · 首个偏差 ${b.trajectory.first_error.time_h} h ${b.trajectory.first_error.role} / ${b.trajectory.first_error.component}`}</p>
      <p>模板运行 {b.trajectory.reference_run_id} · 同一 NumPy 内核</p>
      {b.transport && <p>输运重放{b.transport.passed ? "通过" : "未通过"} · {b.transport.interfaces} 个界面 · {b.transport.flux_values} 项通量 · 最大库存残差 {b.transport.max_residual.inventory_g_h.toExponential(2)} g/h
        {b.transport.first_error && ` · ${b.transport.first_error.time_h} h ${b.transport.first_error.edge ?? b.transport.first_error.node} ${b.transport.first_error.component ?? ""}`}</p>}
      {!!b.evaluation?.differences.length && <p>已调整输入 · {b.evaluation.differences.join("、")}</p>}
    </div>}
    <div className={css.table}><table><caption>{b.matched}/{b.total} 项符合</caption>
      <thead><tr>{["位置", "指标", "计算值", "参考值", "单位", ""].map(s => <th key={s}>{s}</th>)}</tr></thead>
      <tbody>{rows.map(r => <tr key={r.location + "/" + r.metric} data-fail={!r.passed || undefined}><td>{places[r.location] ?? r.location}</td><td>{r.metric}</td>
        <td>{fmt(r.value, 6)}</td><td>{r.reference}</td><td>{r.unit}</td><td>{r.passed ? "✓" : "✕"}</td></tr>)}</tbody></table></div>
  </section>;
}
