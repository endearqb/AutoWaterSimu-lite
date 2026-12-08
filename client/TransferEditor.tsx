import React, {useState} from "react";
import {Button} from "@deepseek-ai/dsh-client-ui-primitives";
import {Cell} from "./upstream/DataPanel";
import {Tokens} from "./UdmFormula";
import { parseDocumentText } from "../shared/document.js";
import styles from "./TransferEditor.module.css";

type Update = (op:Record<string,unknown>, revision?:number) => Promise<unknown>;
export type Definition = {
  edge_parameters?:string[]; boundary_exchange?:"fixed_reservoir";
  parameters:Record<string,number>; bindings:Record<string,{at:string; weights:Record<string,number>}>;
  definitions:{name:string; expr:string}[]; flux_g_h:Record<string,string>;
};

/** A transfer edge between two picked reactors, before it exists: one component and its flux. */
export function TransferDraft({components, disabled, create, cancel, unitsOf}:{
  unitsOf:(key:string)=>{flux:string;density:string}; components:string[]; disabled:boolean; create:(component:string, formula:string) => void; cancel:() => void;
}) {
  const [component, select] = useState(components[0] ?? "");
  const [formula, edit] = useState("0");
  const ready = components.includes(component) && !!formula.trim();
  return <div className={styles.editor}>
    <label>传递组分<select value={component} onChange={e => select(e.target.value)}>
      {components.map(c => <option key={c}>{c}</option>)}
    </select></label>
    <label>通量（{unitsOf(component).flux}）<input className={styles.mono} value={formula} maxLength={512} autoFocus
      onChange={e => edit(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && ready && !disabled) create(component, formula); }}/></label>
    <p className={styles.tokens}><Tokens expr={formula} components={["Cs","Ct"]} parameters={[]}/></p>
    <small>Cs 为起点浓度，Ct 为终点浓度（{unitsOf(component).density}）。正通量由起点流向终点。</small>
    <div className={styles.actions}>
      <Button data-dsh-control variant="outline" size="sm" onClick={cancel}>取消</Button>
      <Button data-dsh-control variant="primary" size="sm" disabled={disabled || !ready} onClick={() => create(component, formula)}>建立传质边</Button>
    </div>
  </div>;
}

export function TransferInspector({id, groupId, definition, instances, parameters, revision, mutate, preview, unitsOf}:{
  unitsOf:(key:string)=>{flux:string}; id:string; groupId:string; definition:Definition; instances:string[]; parameters:Record<string,number>; revision:number; mutate:Update;
  preview:(topology:Record<string,unknown>[])=>void;
}) {
  const [edit, setEdit] = useState<"definition" | "parameters" | "">("");
  const [text, setText] = useState(""), [error, setError] = useState("");
  function start(kind: "definition" | "parameters") {
    setText(JSON.stringify(kind === "definition" ? definition : parameters, null, 2));
    setError("");
    setEdit(kind);
  }
  return <div className={styles.editor}>
    {instances.length > 1 && <small>共享公式应用于 {instances.length} 条传质边</small>}
    {Object.entries(definition.flux_g_h).map(([component,formula]) => <label key={component}>{component} 通量（{unitsOf(component).flux}）
      <Cell label={component+" 通量公式"} revision={revision} value={formula}
        onCommit={(value:string, rev:number) => mutate({kind:"transfer_formula",id,component,formula:value},rev)}/>
    </label>)}
    <details><summary>变量绑定、参数与中间公式</summary>
      {Object.entries(definition.bindings).map(([name,b]) => <p key={name}>{name} = {Object.entries(b.weights)
        .map(([c,w]) => w + " × " + c).join(" + ")}（{b.at}）</p>)}
      {Object.entries({...definition.parameters,...parameters}).map(([k,v]) => <p key={k}>{k} = {v}</p>)}
      {definition.definitions.map(d => <p key={d.name}>{d.name} = {d.expr}</p>)}
      {instances.length > 1 && <p>{instances.join("、")}</p>}
    </details>
    <div className={styles.actions}>
      <Button variant="outline" size="sm" onClick={() => start("definition")}>编辑共享定义</Button>
      <Button variant="outline" size="sm" onClick={() => start("parameters")}>编辑实例参数</Button>
    </div>
    {edit && <form onSubmit={e => {
      e.preventDefault();
      try {
        const value = parseDocumentText(text);
        if (!value || Array.isArray(value) || typeof value !== "object") throw Error("请输入 JSON 对象");
        preview(edit === "definition" ? [{ kind:"set_transfer_definition", id:groupId, definition:value }]
          : [{ kind:"set_transfer_parameters", id, parameters:value }]);
      } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    }}>
      <label>{edit === "definition" ? "共享定义 JSON" : "实例参数 JSON"}<textarea rows={6} value={text} onChange={e => setText(e.target.value)} /></label>
      {error && <small role="alert">{error}</small>}
      <Button type="submit" size="sm">预览修改</Button>
    </form>}
  </div>;
}
