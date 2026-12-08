import React, {useState} from "react";
import {Button} from "@deepseek-ai/dsh-client-ui-primitives";
import {quantityRegistry} from "../shared/quantity-kinds.js";

export type QuantityKind = {key:string; label:string; base_unit:string; report_unit?:string;
  units:{symbol:string; factor:number; source:string}[]};
const empty = {key:"", label:"", base_unit:"", report_unit:"", units:[]};
type Props = {kinds:QuantityKind[]; disabled:boolean; preview:(ops:Record<string,unknown>[])=>void};

export default function QuantityKinds({kinds,disabled,preview}:Props) {
  const [selected,select] = useState("");
  const [row,setRow] = useState<QuantityKind>(empty);
  const change = (key:string) => {
    select(key);
    setRow(structuredClone(kinds.find(k => k.key === key) ?? empty));
  };
  const item = {...row,report_unit:row.report_unit || row.base_unit};
  const next = selected ? kinds.map(k => k.key === selected ? item : k) : [...kinds,item];
  let issue = "";
  try { quantityRegistry(next); } catch (e) { issue = e instanceof Error ? e.message : String(e); }
  const update = (rows:QuantityKind[]) => preview([{kind:"set_quantity_kinds",id:"project",kinds:rows}]);
  function rule(i:number, delta:Partial<QuantityKind["units"][number]>) {
    setRow({...row,units:row.units.map((u,j) => i === j ? {...u,...delta} : u)});
  }
  return <details><summary>计量种类与换算</summary>
    <form onSubmit={e=>{e.preventDefault(); if (!issue) update(next);}}>
      <label>计量种类<select aria-label="计量种类" value={selected} onChange={e=>change(e.target.value)}>
        <option value="">新增种类</option>{kinds.map(k=><option key={k.key} value={k.key}>{k.label}</option>)}
      </select></label>
      <label>种类键<input value={row.key} readOnly={!!selected} maxLength={64} onChange={e=>setRow({...row,key:e.target.value})}/></label>
      <label>种类名称<input value={row.label} maxLength={80} onChange={e=>setRow({...row,label:e.target.value})}/></label>
      <label>基准单位<input value={row.base_unit} maxLength={32} onChange={e=>setRow({...row,base_unit:e.target.value})}/></label>
      {row.units.map((u,i)=><fieldset key={i}><legend>换算规则 {i+1}</legend>
        <label>换算单位<input value={u.symbol} maxLength={32} onChange={e=>rule(i,{symbol:e.target.value})}/></label>
        <label>每单位折合{row.base_unit || "基准单位"}数<input type="number" step="any" value={Number.isFinite(u.factor) ? u.factor : ""}
          onChange={e=>rule(i,{factor:e.target.valueAsNumber})}/></label>
        <label>换算依据<input value={u.source} maxLength={240} onChange={e=>rule(i,{source:e.target.value})}/></label>
        <Button type="button" size="sm" onClick={()=>setRow({...row,units:row.units.filter((_,j)=>j!==i)})}>移除规则</Button>
      </fieldset>)}
      <Button type="button" size="sm" onClick={()=>setRow({...row,units:[...row.units,{symbol:"",factor:1,source:""}]})}>添加换算单位</Button>
      <label>报表单位<select aria-label="报表单位" value={row.report_unit || row.base_unit} onChange={e=>setRow({...row,report_unit:e.target.value})}>
        {[...new Set([row.base_unit,...row.units.map(u=>u.symbol)])].map(unit=><option key={unit}>{unit}</option>)}
      </select></label>
      {issue && row.key && row.base_unit && <output role="status">{issue}</output>}
      <Button size="sm" type="submit" disabled={disabled || !!issue}>预览计量定义</Button>
      {selected && <Button size="sm" type="button" disabled={disabled} onClick={()=>update(kinds.filter(k=>k.key!==selected))}>预览移除种类</Button>}
    </form>
  </details>;
}
