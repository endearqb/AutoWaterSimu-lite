import React, { useEffect, useId, useRef, useState } from "react";
import type { ComponentField } from "./componentField";
import { lowerLimit, rangeError } from "../shared/intensive.js";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import css from "./DataSheet.module.css";
import { useWords } from "./vocabulary";

type Row = {node:string; type:string; components:string[]};
export default function MissingInitials({rows,fields,nodeName,preview,disabled,open}:{
  rows:Row[]; fields:ComponentField[]; nodeName:(id:string)=>string;
  preview:(ops:Record<string,unknown>[])=>void; disabled:boolean; open:boolean;
}) {
  const [ids,select] = useState<string[]>([]), [values,setValues] = useState<Record<string,string>>({});
  const words = useWords();
  const summary = useRef<HTMLElement>(null);
  useEffect(() => { if (open) summary.current?.focus(); }, [open]);
  const selected = rows.filter(r=>ids.includes(r.node));
  const keys = new Set(selected.flatMap(r=>r.components));
  const entries = Object.entries(values).filter(([k,v])=>keys.has(k) && v.trim()!=="");
  const errorId = useId();
  const issues = new Map(entries.map(([key,text]) => {
    const field = fields.find(f=>f.key===key);
    return [key,field && rangeError(field,Number(text))] as const;
  }));
  const valid = !disabled && entries.length > 0 && ![...issues.values()].some(Boolean);
  return <div className={css.inputs}><details open={open || undefined}>
    <summary ref={summary}>缺失初值 · {rows.length} 个节点，{rows.reduce((n,r)=>n+r.components.length,0)} 项</summary>
    <Button size="sm" onClick={()=>select(rows.filter(r=>r.type==="output").map(r=>r.node))}>选中缺值{words.outlet}</Button>
    <div className={css.missingRows}>{rows.map(r=><label key={r.node}>
      <input type="checkbox" checked={ids.includes(r.node)} onChange={e=>select(e.target.checked?[...ids,r.node]:ids.filter(id=>id!==r.node))}/>
      {nodeName(r.node)} · {r.components.join("、")}
    </label>)}</div>
    {selected.length>0 && <form onSubmit={e=>{e.preventDefault(); if (valid) preview([{kind:"fill_missing_initials",id:"project",
      node_ids:selected.map(r=>r.node),values:Object.fromEntries(entries.map(([k,v])=>[k,Number(v)]))}]);}}>
      {fields.filter(f=>keys.has(f.key)).map(f=><label key={f.key}>{f.key} ({f.unit})
        <input type="number" step="any" min={lowerLimit(f)} max={f.range?.max} aria-label={"缺失初值 "+f.key} value={values[f.key]??""}
          aria-invalid={!!issues.get(f.key)} aria-describedby={issues.get(f.key) ? errorId+f.key : undefined}
          onChange={e=>setValues({...values,[f.key]:e.target.value})}/>
        {issues.get(f.key) && <span role="alert" id={errorId+f.key}>{issues.get(f.key)}</span>}
      </label>)}
      <Button type="submit" size="sm" disabled={!valid}>预览填入缺项</Button>
    </form>}
  </details></div>;
}
