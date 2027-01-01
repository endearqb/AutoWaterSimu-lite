import React from "react";
import css from "./ProposalCard.module.css";

export type Capacity = {nodes:number; edges:number; components:number; save_points:number|null; saved_values:number|null;
  limits:{nodes:number; edges:number; components:number; hours:number; saved_values:number}; within_budget:boolean};
export default function CapacityReadout({value:c}:{value:Capacity}) {
  return <p className={c.within_budget ? css.keep : css.note} data-tone={c.within_budget ? undefined : "bad"}>
    {c.within_budget ? "计算预算" : "超出计算预算或时间网格无效"} · 节点 {c.nodes}/{c.limits.nodes} · 边 {c.edges}/{c.limits.edges}
    {" · 组分 "}{c.components}/{c.limits.components} · 保存点 {c.save_points?.toLocaleString("zh-CN") ?? "待定"} · 数值 {c.saved_values?.toLocaleString("zh-CN") ?? "待定"}/{c.limits.saved_values.toLocaleString("zh-CN")}
  </p>;
}
