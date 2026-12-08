import { useEffect, useId, useState } from "react";
import { Button, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { reactionCandidate } from "../shared/reaction-entry.js";
import type { Candidate } from "./udmModel";
import type { InputEntry } from "./ComponentInputs";
import css from "./UdmPanel.module.css";

export type ReactionCatalog = { entries: InputEntry[]; load: (id: string) => Promise<unknown> };
type Entry = {kind:string; candidate:Candidate; profiles:Record<string, Record<string,number>>};

export default function KineticsDefinition({candidate, catalog, disabled, update, onLoad}: {
  candidate:Candidate; catalog:ReactionCatalog; disabled:boolean;
  update:(edit:(c:Candidate) => void) => void; onLoad:(c:Candidate) => void;
}) {
  const conversionId = useId();
  const [id, choose] = useState("");
  const [entry, setEntry] = useState<Entry | null>(null);
  const [profile, setProfile] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setEntry(null);
    setProfile("");
    setError("");
    if (id) catalog.load(id).then(data => { if (current) setEntry(data as Entry); })
      .catch((e:Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [id]); // The session and reactor are fixed for the lifetime of this panel.
  return <details className={css.kinetics}>
    <summary>反应定义与单位</summary>
    <div className={css.definitionTools}>
      <label>目录反应定义<select value={id} disabled={disabled} onChange={e => choose(e.target.value)}>
        <option value="">选择条目</option>
        {catalog.entries.filter(e => e.kind === "reaction").map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
      </select></label>
      {entry && <label>参数工况<select value={profile} disabled={disabled} onChange={e => setProfile(e.target.value)}>
        <option value="">选择工况</option>{Object.keys(entry.profiles).map(p => <option key={p}>{p}</option>)}
      </select></label>}
      {entry && <Button size="sm" disabled={disabled || !profile} onClick={() => onLoad(reactionCandidate(entry, profile))}>载入本池草稿</Button>}
      {error && <span role="alert">{error}</span>}
      {!candidate.schema_version && <Button size="sm" disabled={disabled} onClick={() => update(c => {
        c.schema_version = "udm_draft.v2";
        c.time_conversion = "compile_to_hours";
        c.conserve_mass = false;
        c.definitions = [];
        for (const p of c.processes) {
          p.rate_unit = "";
          p.stoich_expr = Object.fromEntries(Object.entries(p.stoich ?? {}).map(([k,v]) => [k,String(v ?? 0)]));
          delete p.stoich;
        }
      })}>编辑为多基准定义</Button>}
    </div>
    {candidate.schema_version && <>
      <div className={css.inline}>日制参数换算
        <SegmentedControl id={conversionId} label="日制参数换算" disabled={disabled}
          value={candidate.time_conversion ?? "compile_to_hours"}
          options={[{ value: "compile_to_hours", label: "编译时换算到小时" }, { value: "explicit_in_rate", label: "由速率或中间量换算" }]}
          onChange={v => update(c => { c.time_conversion = v as Candidate["time_conversion"]; })} />
      </div>
      <div className={css.scroll}><table className={css.grid} aria-label="有序中间量"><thead><tr>
        <th>符号</th><th>表达式</th><th>单位</th><th></th></tr></thead><tbody>
        {candidate.definitions?.map((row,i) => <tr key={i}>{(["name","expr","unit"] as const).map((field,j) =>
          <td key={field}><input aria-label={["中间量符号","中间量表达式","中间量单位"][j]+" "+(i+1)} data-field={`definitions.${i}.${field}`}
            readOnly={disabled} value={row[field]} onChange={e => update(c => { c.definitions![i][field] = e.target.value; })}/></td>)}
          <td><button disabled={disabled} aria-label={"删除中间量 "+row.name} onClick={() => update(c => { c.definitions!.splice(i,1); })}>×</button></td>
        </tr>)}</tbody></table></div>
      <Button size="sm" disabled={disabled} onClick={() => update(c => { c.definitions!.push({name:"",expr:"",unit:"1"}); })}>添加中间量</Button>
    </>}
  </details>;
}
