import React, { useEffect, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { parseDocumentText } from "../shared/document.js";
import { checkTransferChain } from "../shared/transfer-chain.js";
import type { InputEntry } from "./ComponentInputs";
import type { Definition } from "./TransferEditor";
import type { GraphEdge, GraphNode, TransferDisplay } from "./canvasGraph";
import css from "./DataSheet.module.css";
import { nodeChoices } from "./nodeChoices";
import { useKinds } from "./vocabulary";

type Props = {
  nodes: GraphNode[]; edges: GraphEdge[]; groups: Record<string, Definition>; components: string[]; catalog: InputEntry[];
  displays?: Record<string, TransferDisplay>;
  loadEntry: (id: string) => Promise<unknown>;
  preview: (ops: Record<string, unknown>[]) => void; disabled: boolean;
};
type CatalogTransfer = { definition: Definition; display?: TransferDisplay };
const blank = (component: string) => ({ parameters:{}, edge_parameters:[], bindings:{},
  definitions:[], flux_g_h:component ? { [component]: "0" } : {} });
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

// The layer order is built by picking nodes in turn; each pick can be taken back.
function ChainCheck({ group, nodes, edges, groups }: Pick<Props, "nodes" | "edges" | "groups"> & { group: string }) {
  const [ids, setIds] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const kinds = useKinds();
  function edit(next: string[]) { setIds(next); setChecked(false); }
  const name = (id: string) => String(nodes.find(n => n.id === id)?.data.label || id);
  const left = nodes.filter(n => !ids.includes(n.id));
  let result: ReturnType<typeof checkTransferChain> | undefined, error = "";
  if (checked) {
    try { result = checkTransferChain({nodes, edges, metadata:{transfer_groups:groups}}, group, ids); }
    catch (err) { error = err instanceof Error ? err.message : String(err); }
  }
  return <details><summary>核对界面顺序</summary>
    <ol className={css.order} aria-label="层序">
      {ids.map((id, i) => <li key={id}>
        <span>{i + 1}</span>{name(id)}
        <button type="button" aria-label={"移除 " + name(id)} onClick={() => edit(ids.filter(x => x !== id))}>×</button>
      </li>)}
    </ol>
    <div className={css.catalog}>
      <label>追加下一层<select value="" disabled={!left.length} onChange={e => { if (e.target.value) edit([...ids, e.target.value]); }}>
        <option value="">{ids.length ? "选择下一层" : "选择最上层"}</option>
        {nodeChoices(nodes, left, kinds).map(n => <option key={n.id} value={n.id}>{n.label}</option>)}
      </select></label>
      {ids.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => edit([])}>清空</Button>}
      <Button type="button" size="sm" disabled={ids.length < 2} onClick={() => setChecked(true)}>核对界面</Button>
    </div>
    {error && <small role="alert">{error}</small>}
    {result && <div role="status">
      <p>{result.interfaces.filter(p => p.edges.length === 1).length}/{result.interfaces.length} 个界面匹配 · {result.components.length} 项通量（{result.unit}）</p>
      {result.interfaces.filter(p => p.edges.length !== 1).map(p =>
        <p key={p.source}>{name(p.source)} → {name(p.target)} · {p.edges.length ? "重复 " + p.edges.length + " 条" : "缺失"}</p>)}
      {result.unexpected.map(e => <p key={e.id}>多出的界面 {name(e.source)} → {name(e.target)}</p>)}
    </div>}
  </details>;
}

export default function TransferAuthoring({ nodes, edges, groups, displays = {}, components, catalog, loadEntry, preview, disabled }: Props) {
  const [group, setGroup] = useState(""), [name, setName] = useState("");
  const kinds = useKinds();
  const [edgeId, setId] = useState(() => "transfer_" + crypto.randomUUID().slice(0, 8));
  const [source, setSource] = useState(""), [target, setTarget] = useState("");
  const [entryId, setEntry] = useState(""), [entry, setData] = useState<CatalogTransfer | null>(null);
  const [text, setText] = useState(() => pretty(blank(components[0])));
  const [roles, setRoles] = useState<Record<string,string>>({}), [params, setParams] = useState<Record<string,string>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    if (!entryId) return;
    let active = true;
    loadEntry(entryId).then(data => { if (active) setData(data as CatalogTransfer); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [entryId]);
  let definition = group ? groups[group] : entry?.definition;
  let parseError = "";
  if (!group && !entryId) {
    try {
      const input = parseDocumentText(text);
      if (!input || Array.isArray(input) || typeof input !== "object" || !Array.isArray(input.edge_parameters))
        throw Error("须填写含 edge_parameters 的传质定义");
      definition = input;
    } catch (err) { parseError = err instanceof Error ? err.message : String(err); }
  }
  const internal = nodes.filter(n => n.type !== "input" && n.type !== "output");
  const options = (choices: GraphNode[]) => nodeChoices(nodes, choices, kinds).map(n => <option key={n.id} value={n.id}>{n.label}</option>);
  const display: TransferDisplay = (group ? displays[group] : entry?.display) ?? {};
  // A catalog's named node is chosen by what is read there, e.g. 进泥固体浓度.
  const roleLabel = (k: string) => {
    const reads = Object.entries(entry?.definition.bindings ?? {}).filter(([, b]) => b.at === k).map(([v]) => display.names?.[v] ?? v);
    return (reads.length ? reads.join("、") : k) + "取自";
  };
  const named = entry && !group ? [...new Set(Object.values(entry.definition.bindings).map(b => b.at).filter(at => !["source","target"].includes(at)))] : [];
  const fields = (definition?.edge_parameters ?? []).filter(k => typeof k === "string");
  const ready = !!(source && target && source !== target && edgeId.trim() && definition && (group || (name.trim() && !Object.hasOwn(groups, name.trim())))) &&
    fields.every(k => params[k]?.trim() && Number.isFinite(Number(params[k]))) && named.every(k => roles[k]);
  function submit() {
    if (!ready || disabled) return;
    const base = { id:edgeId.trim(), source, target, group:group || name.trim(),
      parameters:Object.fromEntries(fields.map(k => [k, Number(params[k])])) };
    preview([!group && entryId ? { kind:"apply_catalog", ...base, entry_id:entryId, roles }
      : { kind:"add_transfer_instance", ...base, ...(!group && { definition }) }]);
  }
  return <form className={css.inputs} onSubmit={e => { e.preventDefault(); submit(); }}>
    <div className={css.catalog}>
      <label>共享传质组<select value={group} onChange={e => { setGroup(e.target.value); setParams({}); }}>
        <option value="">新建共享定义</option>{Object.keys(groups).map(g => <option key={g} value={g}>{displays[g]?.label ?? g}</option>)}
      </select></label>
      {!group && <>
        <label>组 ID<input value={name} onChange={e => setName(e.target.value)} /></label>
        <label>定义来源<select value={entryId} onChange={e => { setEntry(e.target.value); setData(null); setRoles({}); setParams({}); setError(""); }}>
          <option value="">手工录入</option>{catalog.filter(row => row.kind === "transfer").map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select></label>
      </>}
    </div>
    {!group && !entryId && <label>共享定义 JSON<textarea className={css.entry} rows={7} value={text} onChange={e => setText(e.target.value)} /></label>}
    {(entryId || group) && definition && <details><summary>共享参数、绑定与通量</summary><pre className={css.entry}>{pretty(definition)}</pre></details>}
    {group && <ChainCheck key={group} group={group} nodes={nodes} edges={edges} groups={groups} />}
    <div className={css.catalog}>
      {named.map(k => <label key={k}>{roleLabel(k)}<select value={roles[k] ?? ""} onChange={e => setRoles({...roles, [k]:e.target.value})}>
        <option value="">选择节点</option>{options(nodes)}
      </select></label>)}
      <label>界面 ID<input value={edgeId} onChange={e => setId(e.target.value)} /></label>
      <label>界面起点<select value={source} onChange={e => setSource(e.target.value)}><option value="">选择节点</option>{options(definition?.boundary_exchange ? nodes : internal)}</select></label>
      <label>界面终点<select value={target} onChange={e => setTarget(e.target.value)}><option value="">选择节点</option>{options((definition?.boundary_exchange ? nodes : internal).filter(n => n.id !== source))}</select></label>
      {fields.map(k => {
        const values = display.values?.[k];
        const name = display.names?.[k] ?? k;
        return values ? <label key={k}>{name}<select value={params[k] ?? ""} onChange={e => setParams({...params,[k]:e.target.value})}>
          <option value="">选择</option>{Object.entries(values).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        </select></label>
          : <label key={k}>{name}<input type="number" step="any" value={params[k] ?? ""} onChange={e => setParams({...params,[k]:e.target.value})} /></label>;
      })}
      <Button type="submit" size="sm" disabled={disabled || !ready}>预览建立传质界面</Button>
    </div>
    {(error || parseError) && <small role="alert">{error || parseError}</small>}
  </form>;
}
