import React, { useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { Props } from "./ResultCard";
import type { GraphNode } from "./canvasGraph";
import { useResultDraft } from "./resultDrafts";
import { useQuery } from "./resultData";
import css from "./ResultCard.module.css";
import { useWords } from "./vocabulary";

type Term = {target:string; component:string; factor:string};
type Reading = {selection:{value:number|null; unit:string; reason?:string; label:string; formula:string; report:string; origin:string}};
export default function EngineeringReadout({request, node, graph, component, components, setComponent, runA, hashes, frame}: Props & {node:GraphNode}) {
  const outlet = node.type === "output", inside = !outlet && node.type !== "input";
  const scope = JSON.stringify([runA, node.id, hashes.expected_hash]);
  const [metric, setMetric] = useResultDraft(scope+"metric", outlet ? "throughput" : inside ? "inventory" : "outflow");
  const [factor, setFactor] = useResultDraft(scope+"factor", "");
  const [assumption, setAssumption] = useResultDraft(scope+"assumption", "");
  const [label, setLabel] = useResultDraft(scope+"label", "");
  const [product, setProduct] = useResultDraft(scope+"product", "");
  const [productKeys, setKeys] = useResultDraft<string[]>(scope+"keys", []);
  const [useEdges, setUseEdges] = useResultDraft(scope+"edges", !outlet);
  const [sourceEdges,setSources] = useResultDraft<string[]>(scope+"sources", []);
  const [productEdges,setEdges] = useResultDraft<string[]>(scope+"products", []);
  const [terms, setTerms] = useResultDraft<Term[]>(scope+"terms", []);
  const business = metric === "business_concentration", estimate = metric === "stoichiometric_estimate";
  const words = useWords();
  const reactors = graph.nodes.filter(n => n.type === "udm");
  const outlets = graph.nodes.filter(n => n.type === "output");
  const edges = graph.edges.filter(e => e.data?.kind !== "transfer");
  const targets = [...reactors.map(n => ({value:"node:"+n.id,label:"反应 · "+String(n.data.label || n.id)})),
    ...edges.map(e => ({value:"edge:"+e.id,label:words.flow+" · "+e.source+" → "+e.target+" ("+e.id+")"}))];
  const name = (n:GraphNode) => String(n.data.label || n.id);
  const needsProduct = metric === "specific_load" || (estimate && !!product);
  const flowMetric = metric === "throughput" || metric === "specific_load";
  const chooseSources = flowMetric && useEdges;
  const ready = (!chooseSources || !!sourceEdges.length) && (!needsProduct || (!!product && productKeys.length > 0 && (product !== "edges" || productEdges.length > 0))) &&
    (!business || Number(factor) > 0 && Number.isFinite(Number(factor))) && (!(estimate || business) || !!assumption.trim()) &&
    (!estimate || !!label.trim() && terms.length > 0 && terms.every(t => t.factor.trim() && Number.isFinite(Number(t.factor))));
  const args = {run_id:runA, mode:"engineering", metric, index:frame.frame.index, expected_hash:hashes.expected_hash,
    ...(estimate ? {quantity_label:label, estimate_terms:terms.map(t => ({[t.target.startsWith("node:") ? "node_id" : "edge_id"]:t.target.slice(5), component:t.component, factor:Number(t.factor)}))} : {component, ...(chooseSources ? {source_edges:sourceEdges} : {object_id:node.id})}),
    ...(business && {business_factor:Number(factor)}), ...((business || estimate) && {assumption}),
    ...(needsProduct && {...(product === "edges" ? {product_edges:productEdges} : {product_outlet:product.slice(7)}), product_components:productKeys})};
  const read = useQuery<Reading>(request, "run-result", ready ? args : null);
  const report = read.value?.selection.report;
  const [copied, setCopied] = useState("");
  const [manual, setManual] = useState("");
  const changeTerm = (i:number, delta:Partial<Term>) => setTerms(terms.map((v,j) => j === i ? {...v,...delta} : v));
  return <div className={css.engineering}>
    <label>指标 <select value={metric} onChange={e => setMetric(e.target.value)}>
      <option value="concentration">{outlet ? words.outlet+"流量加权浓度" : "节点存储浓度"}</option>
      {inside && <option value="inventory">节点库存</option>}
      <option value="inflow">{words.flow}流入</option><option value="outflow">{words.flow}流出</option>
      {node.type === "udm" && <option value="reaction">节点净反应生成量</option>}
      <option value="throughput">边界输送量</option><option value="specific_load">单位产品负荷</option>
      {(!frame.frame.quantity_kind || business) && <option value="business_concentration">业务浓度 · 元/m³</option>}
      {!!targets.length && <option value="stoichiometric_estimate">外部计量估算</option>}
    </select></label>
    {!estimate && <label>组分 <select value={component} onChange={e => setComponent(e.target.value)}>
      {components.map(k => <option key={k}>{k}</option>)}</select></label>}
    {flowMetric && outlet && <label>分子边界 <select value={useEdges ? "edges" : "outlet"} onChange={e => setUseEdges(e.target.value === "edges")}>
      <option value="outlet">当前{words.outlet}</option><option value="edges">选定{words.flow}边</option></select></label>}
    {chooseSources && <fieldset><legend>分子边界{words.flow}边</legend>{edges.map(e => <label key={e.id}>
      <input type="checkbox" checked={sourceEdges.includes(e.id)} onChange={v => setSources(v.target.checked ? [...sourceEdges,e.id] : sourceEdges.filter(id => id !== e.id))}/> {e.source} → {e.target} ({e.id})
    </label>)}</fieldset>}
    {business && <label>换算系数（元/m³ 每单位模型浓度）<input value={factor} inputMode="decimal" onChange={e => setFactor(e.target.value)}/></label>}
    {estimate && <>
      <label>估算对象 <input maxLength={64} value={label} onChange={e => setLabel(e.target.value)}/></label>
      {terms.map((t,i) => <div key={i} className={css.term}>
        <select aria-label={"估算来源 "+(i+1)} value={t.target} onChange={e => changeTerm(i,{target:e.target.value})}>
          {targets.map(n => <option key={n.value} value={n.value}>{n.label}</option>)}</select>
        <select aria-label={"反应组分 "+(i+1)} value={t.component} onChange={e => changeTerm(i,{component:e.target.value})}>
          {components.map(k => <option key={k}>{k}</option>)}</select>
        <label>有符号质量系数 <input inputMode="decimal" value={t.factor} onChange={e => changeTerm(i,{factor:e.target.value})}/></label>
        <Button size="sm" onClick={() => setTerms(terms.filter((_,j) => j !== i))}>移除此项</Button>
      </div>)}
      <Button size="sm" disabled={terms.length >= 16} onClick={() => setTerms([...terms,{target:targets[0].value, component, factor:""}])}>添加估算项</Button>
    </>}
    {(estimate || business) && <label>换算假设与来源 <input maxLength={400} value={assumption} onChange={e => setAssumption(e.target.value)}/></label>}
    {(metric === "specific_load" || estimate) && <>
      <label>产品分母 <select value={product} onChange={e => setProduct(e.target.value)}>
        <option value="">{estimate ? "按 t/h 报告" : "选择产品"+words.outlet}</option>
        {outlets.map(n => <option key={n.id} value={"outlet:"+n.id}>{name(n)}</option>)}
        <option value="edges">选定{words.flow}边</option></select></label>
      {product === "edges" && <fieldset><legend>产品边界{words.flow}边</legend>{edges.map(e => <label key={e.id}>
        <input type="checkbox" checked={productEdges.includes(e.id)} onChange={v => setEdges(v.target.checked ? [...productEdges,e.id] : productEdges.filter(id => id !== e.id))}/> {e.source} → {e.target} ({e.id})
      </label>)}</fieldset>}
      {product && <fieldset><legend>计入产品质量的组分</legend>{components.map(k => <label key={k}>
        <input type="checkbox" checked={productKeys.includes(k)} onChange={e => setKeys(e.target.checked ? [...productKeys,k] : productKeys.filter(v => v !== k))}/> {k}
      </label>)}</fieldset>}
    </>}
    {read.error && <p role="alert" className={css.error}>{read.error}</p>}
    {read.loading && <p role="status">读取保存点…</p>}
    {read.value && report && <><output>{read.value.selection.value?.toLocaleString(undefined,{maximumSignificantDigits:8}) ?? read.value.selection.reason} {read.value.selection.unit}</output>
      <details><summary>来源与计算口径</summary><pre>{report}</pre></details>
      <Button size="sm" onClick={async () => {
        try { await navigator.clipboard.writeText(report); setCopied(report); }
        catch { setManual(report); }
      }}>{copied === report ? "已复制" : "复制报告读数"}</Button>
      {manual === report && <textarea aria-label="报告读数" readOnly value={report} onFocus={e => e.target.select()}/>}
    </>}
  </div>;
}
