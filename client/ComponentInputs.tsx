import React, { useEffect, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import QuantityKinds, {type QuantityKind} from "./QuantityKinds";
import css from "./DataSheet.module.css";
import { nodeChoices } from "./nodeChoices";
import { useKinds } from "./vocabulary";
import { basisAliases, basisKey, customMeasure, rateUnitPreview, reportingBasis, stableBasisKey } from "../shared/udm-units.js";

export type InputEntry = { id: string; kind: string; label: string; type?: string };
type Field = { key: string; label: string; unit: string; basis: string; basis_key?:string };

export default function ComponentInputs({ fields, catalog, nodes, preview, loadEntry, disabled, udm, kinds = [] }: {
  fields: Field[]; kinds?:QuantityKind[];
  catalog: InputEntry[];
  nodes: { id: string; type: string; data: Record<string, unknown> }[];
  loadEntry: (id: string) => Promise<unknown>;
  preview: (topology: Record<string, unknown>[]) => void;
  disabled: boolean;
  udm:boolean;
}) {
  const nodeKinds = useKinds();
  const [key, setKey] = useState(""), [unit, setUnit] = useState(""), [basis, setBasis] = useState("");
  const [stable,setStable] = useState(""), [mapping,setMapping] = useState(new Map<string,string>());
  const [entryId, chooseEntry] = useState(""), [nodeId, chooseNode] = useState("");
  const [more, expand] = useState(false), [detail, setDetail] = useState("");
  useEffect(() => {
    if (!entryId || !more) return;
    let active = true;
    setDetail("正在读取…");
    loadEntry(entryId).then(value => { if (active) setDetail(JSON.stringify(value, null, 2)); })
      .catch(error => { if (active) setDetail(error.message); });
    return () => { active = false; };
  }, [entryId, more]);
  const entry = catalog.find(row => row.id === entryId);
  const targetNodes = nodes.filter(n => n.type === entry?.type);
  const unitAliases = basisAliases([],kinds);
  const native = customMeasure(unit,unitAliases);
  const field = {key:key.trim(),label:key.trim(),unit:unit.trim(),basis:native ? "" : basis.trim(),...(!native && stable.trim() && {basis_key:stable.trim()})};
  let rate:{unit?:string; message?:string};
  try { rate = rateUnitPreview(field,basisAliases([...fields,field], kinds)); }
  catch (e) { rate = {message:e instanceof Error ? e.message : String(e)}; }
  const validField = key.trim() && unit.trim() && (!udm || !rate.message) && !fields.some(f => f.key === key.trim());
  const registered = new Set(fields.filter(f=>f.basis_key).flatMap(f=>[basisKey(reportingBasis(f)),f.basis_key]));
  const names = new Map<string,string>();
  for (const f of fields) {
    if (customMeasure(f.unit,unitAliases)) continue;
    const label = reportingBasis(f), normalized = basisKey(label);
    if (normalized && !registered.has(normalized) && !names.has(normalized)) names.set(normalized,label);
  }
  const bases = [...names.values()];
  const selected = Object.fromEntries([...mapping].filter(([b,v])=>bases.includes(b) && v.trim()).map(([b,v])=>[b,v.trim()]));
  return (
    <div className={css.inputs}>
      <QuantityKinds key={JSON.stringify(kinds)} kinds={kinds} disabled={disabled} preview={preview}/>
      <details>
        <summary>添加组分</summary>
        <form onSubmit={e => {
          e.preventDefault();
          if (validField) preview([{ kind: "set_components", id: "project",
            fields: [...fields, field] }]);
        }}>
          <label>组分键<input value={key} onChange={e => setKey(e.target.value)} maxLength={64} /></label>
          <label>单位<input value={unit} onChange={e => setUnit(e.target.value)} /></label>
          {native ? <output>计量种类 · {native.kind.label}</output> : <label>计量基准<input value={basis} onChange={e => setBasis(e.target.value)} /></label>}
          {udm && !native && <label>稳定基准键（可选）<input value={stable} onChange={e=>setStable(e.target.value)}/></label>}
          {udm && key && unit && <output>{rate.message || "显式速率单位 · " + rate.unit}</output>}
          <Button type="submit" size="sm" disabled={disabled || !validField}>预览添加</Button>
        </form>
      </details>
      {udm && bases.length>0 && <details><summary>迁移计量基准</summary><form onSubmit={e=>{
        e.preventDefault();
        if (Object.keys(selected).length && Object.values(selected).every(stableBasisKey))
          preview([{kind:"migrate_basis",id:"project",mapping:selected}]);
      }}>
        {bases.map(b=><label key={b}>{b} · 稳定键<input value={mapping.get(b)??""} onChange={e=>setMapping(new Map(mapping).set(b,e.target.value))}/></label>)}
        <Button type="submit" size="sm" disabled={disabled || !Object.keys(selected).length || !Object.values(selected).every(stableBasisKey)}>预览基准迁移</Button>
      </form></details>}
      <details>
        <summary>标准输入目录</summary>
        <div className={css.catalog}>
          <label>目录条目<select value={entryId} onChange={e => { chooseEntry(e.target.value); chooseNode(""); expand(false); setDetail(""); }}>
            <option value="">选择条目</option>
            {catalog.map(row =>
              <option key={row.id} value={row.id}>{row.label}</option>)}
          </select></label>
          {entry?.kind === "initials" && <label>目标节点<select value={nodeId} onChange={e => chooseNode(e.target.value)}>
            <option value="">选择节点</option>
            {nodeChoices(nodes, targetNodes, nodeKinds).map(n => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select></label>}
          {entry && <Button size="sm" aria-expanded={more} onClick={() => expand(!more)}>查看条目</Button>}
          {entry && ["components", "initials"].includes(entry.kind) && <Button size="sm" disabled={disabled || (entry.kind === "initials" && !targetNodes.some(n => n.id === nodeId))}
            onClick={() => entry && preview([{ kind: "apply_catalog", id: entry.kind === "components" ? "project" : nodeId, entry_id: entry.id }])}>
            预览应用
          </Button>}
          {entry && more && <pre className={css.entry} aria-label="目录原始数据">{detail}</pre>}
        </div>
      </details>
    </div>
  );
}
