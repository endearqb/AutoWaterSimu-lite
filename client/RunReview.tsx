// The run confirmation: what this run computes and from where, the plant it runs on by name,
// and the identifiers needed to reproduce it gathered in one place.
import React, { useEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import clsx from "clsx";
import glass from "./liquidGlass.module.css";
import css from "./RunReview.module.css";
import CopyCode, { codes } from "./CopyCode";
import type { Graph, TransferDisplay } from "./canvasGraph";
import { classLabel, type QuantityClass } from "./componentField";
import { componentFields } from "../shared/document.js";
import { weatherNames } from "../shared/bsm1-weather.js";
import { interval, num, numText, prettyExpr, settingNames, solverNames } from "./readable";
import { useWords } from "./vocabulary";

type Weather = keyof typeof weatherNames;
export type Continuation = {
  run_id: string; index: number; time_h: number; state_sha256: string;
  mode?: "continue" | "seed"; is_last?: boolean;
  kept_nodes?: string[]; kept_components?: string[]; roundoff?: { count: number; min: number };
};
export function ContinuationPoint({ point }: { point: Continuation }) {
  return <>
    {numText(point.time_h)} h{point.is_last === true && " 末点"}{" "}
    <small>第 {point.index} 点{point.mode === "seed" ? "播种" : point.mode === "continue" ? "续算" : ""}
      {point.roundoff && " · " + point.roundoff.count + " 个尾差归零"}</small>
  </>;
}

export type RunReactor = {
  label?:string; volume?:number;
  node_id: string;
  binding: { version: number; variable_bindings: { local_var: string; canonical_var: string }[] };
  udm: {
    name: string;
    processes: { name: string; rate_expr: string }[];
    parameters: { name: string; override?: number; default_value: number; unit: string }[];
  };
};
export type RunReview = {
  scenario?:{id:string;name:string;source_run_id:string};
  comparison?:{base:string;base_scenario_id:string;groups:Record<string,{changes:number;objects:number}>};
  engine: string;
  worker_version: string;
  model_name: string;
  run_id: string;
  job_sha256: string;
  expires_at: number;
  source_revision: number;
  active_compute_revision?: number;
  authorization_revision?: number;
  compute_revision?: number;
  generation: number;
  time_limit_sec: number;
  components: string[];
  nodes: number;
  edges: number;
  defaults: string[];
  parameters: { hours: number; steps_per_hour: number; solver_method: string; tolerance: number; max_step_h?: number };
  input_summary: {
    counts?:{reactors:number;hydraulic:number;inlets:number;transfers:number;versions:number;overrides:number};
    versions?:{name:string;version:number;count:number;hash:string}[];
    continuation?: Continuation;
    weather_evaluation?: { weather: Weather; standard_history: boolean; issues: string[] };
    evaluation?: { roles?: Record<string, string>; issues: string[]; standard_inputs?: boolean };
    saved_values?: number;
    bsm1?: { weather?: Weather; seed?: { run_id: string; time_h: number; revision: number }; forcing?: string; first_flow_m3_h?: number; standard_inputs: boolean; aeration: { id: string; volume: number; kla_h: number }[] };
    inlet_series?: { id: string; name: string; sha256: string; slice?: {start_h:number; end_h:number}; points: number; end_h: number }[];
    units?: Record<string, string>;
    quantity_classes?: Record<string, QuantityClass & {unit:string; conversion:{offset:number}}>;
    quantity_kinds?:import("./QuantityKinds").QuantityKind[];
    transfers: { group: string; edges: number; flux_g_h: Record<string, string> }[];
    reactors: RunReactor[];
    inlets: { id: string; concentrations: Record<string, number> }[];
    flows: { id: string; flow_rate: number }[];
  };
};
type Editor = Graph & {
  metadata?: Graph["metadata"] & { transfer_groups?: Record<string, { bindings?: Record<string, { at: string }> }> };
};

const libraries: Record<string, string> = { numpy: "NumPy", scipy: "SciPy", python: "Python", torch: "PyTorch" };
const duration = (h: number) => (h >= 48 && h % 24 === 0 ? h / 24 + " 天" : numText(h) + " h");
const versions = (v: string) =>
  v.split(/\s+/).filter(Boolean).map((part) => {
    const [name, version] = part.split("/");
    return (libraries[name] ?? name) + (version ? " " + version : "");
  }).join(" · ");
const chain = (names: string[]) => (names.length > 5 ? [...names.slice(0, 2), "…", ...names.slice(-1)] : names).join(" → ");

/** A table that shows its first rows and folds the rest behind one button. */
function Folded({ head, rows, first }: { head?: React.ReactNode; rows: React.ReactNode[]; first: number }) {
  const [all, setAll] = useState(false);
  const shown = all || rows.length <= first + 1 ? rows : rows.slice(0, first);
  return (
    <div className={css.table}>
      <table>
        {head && <thead>{head}</thead>}
        <tbody>
          {shown}
          {shown.length < rows.length && (
            <tr>
              <td colSpan={3}>
                <button type="button" className={css.more} onClick={() => setAll(true)}>
                  其余 {rows.length - shown.length} {head ? "条" : "项"}
                </button>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default function RunReviewCard({ review, editor:currentEditor, className, closeButton, notice, children, extras, request }: {
  review: RunReview;
  editor: Editor;
  /** Where the card sits among the run bar's popovers. */
  className?: string;
  closeButton: React.ReactNode;
  notice?: React.ReactNode;
  /** The decision buttons. */
  children: React.ReactNode;
  extras?:React.ReactNode;
  request:(op:string,body:Record<string,unknown>)=>Promise<unknown>;
}) {
  const [page,setPage]=useState<number|null>(null), [network,openNetwork]=useState(false);
  const words = useWords();
  const ruleNames: Record<string, string> = { fixed: "固定", inlet: "跟随" + words.inlet, balance: words.volume + "平衡" };
  const call = useRef(request); call.current = request;
  const [detail,setDetail]=useState<Partial<RunReview["input_summary"]> & {network_editor?:Editor}>({}), [error,report]=useState("");
  useEffect(()=>{
    if (page===null && !network) return;
    let alive=true;
    const query=(section:string)=>call.current("run-details",{run_id:review.run_id,job_sha256:review.job_sha256,section,...(section==="reactors"&&{offset:page})});
    Promise.all([page===null?{}:query("reactors"),network?query("network"):{}]).then(([r,n])=>{
      if(alive){setDetail({...r as Partial<RunReview["input_summary"]>,...n as Partial<RunReview["input_summary"]>});report("");}
    }).catch(e=>{if(alive) report(e.message);});
    return ()=>{alive=false;};
  },[page,network,review.run_id,review.job_sha256]);
  const s = {...review.input_summary,...detail};
  const editor = detail.network_editor ?? currentEditor;
  const p = review.parameters;
  const nodeName = (id: string) => String(s.reactors.find(r=>r.node_id===id)?.label || editor.nodes.find((n) => n.id === id)?.data.label || id);
  const edge = (id: string) => editor.edges.find((e) => e.id === id);
  const fields = new Map((componentFields(editor) as { key: string; label: string }[]).map((f) => [f.key, f.label]));
  const unit = (k: string) => s.quantity_classes?.[k]?.unit ?? s.units?.[k] ?? "mg/L";
  const weather = s.bsm1?.weather ?? s.weather_evaluation?.weather;
  const what = s.bsm1?.seed ? "开环" + weatherNames[weather ?? "dry"]
    : s.continuation ? (s.continuation.mode === "seed" ? "播种续算" : "续算") : s.weather_evaluation ? weatherNames[s.weather_evaluation.weather] : review.model_name;
  const parent = s.continuation?.run_id ?? s.bsm1?.seed?.run_id;
  const points = 1 + Math.round(p.hours * p.steps_per_hour);
  const solver = s.bsm1 ? "稀疏 BDF" : solverNames[p.solver_method] ?? p.solver_method;
  const hydraulic = s.counts?.hydraulic ?? s.flows.length;
  const interfaces = s.counts?.transfers ?? s.transfers.reduce((n, g) => n + g.edges, 0);

  // Reactors: the UDM reactors this run binds, or the BSM1 template's aerated tanks.
  const reactors = s.reactors.length
    ? s.reactors.map((r) => {
        const kla = r.udm.parameters.find((x) => x.name === "kla_h");
        return { id: r.node_id, volume: r.volume ?? editor.nodes.find((n) => n.id === r.node_id)?.data.volume as number | undefined,
          kla: kla ? kla.override ?? kla.default_value : undefined, own: kla?.override != null,
          others: r.udm.parameters.filter((x) => x.name !== "kla_h" && x.override != null) };
      })
    : (s.bsm1?.aeration ?? []).map((r) => ({ id: r.id, volume: r.volume, kla: r.kla_h, own: false, others: [] as RunReactor["udm"]["parameters"] }));
  const hasKla = reactors.some((r) => r.kla !== undefined);
  const models = [...new Map(s.reactors.map((r) => [r.udm.name + "\u0000" + r.binding.version, r])).values()];
  const renamed = s.reactors.flatMap((r) => r.binding.variable_bindings.filter((b) => b.local_var !== b.canonical_var)
    .map((b) => nodeName(r.node_id) + " " + b.local_var + " → " + b.canonical_var));

  const evaluation = s.evaluation
    ? s.evaluation.issues.length ? { ok: false, text: s.evaluation.issues.join("；") }
      : { ok: true, text: "BSM1 角色已全部识别", note: s.evaluation.standard_inputs ? "标准输入" : "已调整输入" }
    : s.weather_evaluation
      ? s.weather_evaluation.standard_history ? { ok: true, text: "逐组分参考", note: "标准历史" }
        : { ok: false, text: s.weather_evaluation.issues.join("；") }
      : s.bsm1 ? s.bsm1.standard_inputs ? { ok: true, text: "标准开环工况" } : { ok: false, text: "已调整的开环工况" }
        : null;

  return (
    <aside className={clsx(glass.sheet, className, css.card)} aria-label="运行确认">
      <header className={css.head}>
        <div className={css.heading}>
          <strong>{review.scenario?.name ?? what} · {duration(p.hours)}</strong>
          <small>{what === review.model_name ? "" : review.model_name + " · "}修订 {review.source_revision}</small>
        </div>
        {closeButton}
      </header>
      <div className={css.body}>
        <dl className={css.facts}>
          <dt>有效至</dt><dd><time dateTime={new Date(review.expires_at).toISOString()}>{new Date(review.expires_at).toLocaleTimeString()}</time></dd>
          {review.comparison && <><dt>相比{review.comparison.base}</dt><dd>{Object.entries({equations:"方程",parameters:"参数值",sources:"来源",inputs:"其他输入"})
            .map(([k,label])=>label+" "+review.comparison!.groups[k].changes+" 项").join(" · ")}</dd></>}
          <dt>起点</dt>
          <dd>
            {s.continuation ? <ContinuationPoint point={s.continuation} />
              : s.bsm1?.seed ? <>{(weather === "dry" || !weather ? "稳态" : "旱天") + "运行 " + numText(s.bsm1.seed.time_h) + " h 末点"} <small>修订 {s.bsm1.seed.revision}</small></>
              : "各节点初值"}
          </dd>
          <dt>{words.inlet}</dt>
          <dd>
            {s.bsm1?.forcing ? <>{s.bsm1.forcing}{s.bsm1.first_flow_m3_h != null && <small> 首点 {numText(s.bsm1.first_flow_m3_h)} m³/h</small>}</>
              : s.inlet_series?.length ? s.inlet_series.map((x) => (
                <span key={x.id} className={css.line}>{s.inlet_series!.length > 1 && nodeName(x.id) + "："}{x.name} · {x.points} 点 · {x.slice ? "原表 "+numText(x.slice.start_h)+"–"+numText(x.slice.end_h) : "0–"+numText(x.end_h)} h</span>))
              : "常数" + words.inlet}
          </dd>
          <dt>计算</dt>
          <dd>
            {review.engine === "numpy" ? "NumPy" : "PyTorch"} · {solver} · {interval(p.steps_per_hour)}保存 <small>共 {points} 点{s.saved_values ? "，" + s.saved_values.toLocaleString("zh-CN") + " 个数值" : ""}</small>
          </dd>
          <dt>工艺</dt>
          <dd>
            {[(s.counts?.reactors || reactors.length) ? (s.counts?.reactors || reactors.length) + " 个反应池" : review.nodes + " 个节点", hydraulic + " 条" + words.flow + "边",
              interfaces ? interfaces + " 个传质界面" : ""].filter(Boolean).join(" · ")}
          </dd>
          {evaluation && (
            <>
              <dt>评价</dt>
              <dd>
                <span className={css.pill} data-ok={evaluation.ok || undefined}>{evaluation.text}</span>
                {evaluation.note && " " + evaluation.note}
              </dd>
            </>
          )}
          {review.defaults.length > 0 && (
            <>
              <dt>默认值</dt>
              <dd>{review.defaults.map((k) => settingNames[k] ?? k).join("、")}</dd>
            </>
          )}
        </dl>
        {!!s.counts?.reactors && <div className={css.section}>
          <p>运行绑定 · {s.versions?.map(v=>v.name+" v"+v.version+" × "+v.count).join("、")}
            {(s.counts.versions>8) && " 等 "+s.counts.versions+" 个版本"}</p>
          {page===null ? <Button size="sm" onClick={()=>setPage(0)}>查看反应池明细</Button> :
            <><Button size="sm" disabled={page===0} onClick={()=>setPage(page-1)}>上一池</Button>
              {" "+(page+1)+" / "+s.counts.reactors+" "}
              <Button size="sm" disabled={page+1>=s.counts.reactors} onClick={()=>setPage(page+1)}>下一池</Button></>}
        </div>}
        {s.counts && !network && <Button size="sm" onClick={()=>openNetwork(true)}>查看{words.flow}、传质和{words.inlet}明细</Button>}
        {error && <p role="alert">{error}</p>}

        {reactors.length > 0 && (
          <details className={css.section} open>
            <summary>
              反应池
              <small>
                {[models.map((m) => m.udm.name + " 第 " + m.binding.version + " 版").join("、"),
                  s.reactors.length ? (renamed.length ? renamed.length + " 个变量改名" : review.components.length + " 个组分与项目同名") : ""]
                  .filter(Boolean).join(" · ")}
              </small>
            </summary>
            <div className={css.table}>
              <table>
                <thead>
                  <tr><th>反应池</th><th className={css.n}>容积</th>{hasKla && <th className={css.n}>KLa</th>}</tr>
                </thead>
                <tbody>
                  {reactors.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {nodeName(r.id)}
                        {r.others.length > 0 && <small className={css.sub}>本池覆盖 {r.others.map((x) => x.name + " " + numText(x.override)).join("、")}</small>}
                      </td>
                      <td className={css.n}>{r.volume == null ? "—" : numText(r.volume) + " m³"}</td>
                      {hasKla && <td className={css.n}>{r.own && <span className={css.own}>本池覆盖</span>}{r.kla == null ? "—" : numText(r.kla) + " h⁻¹"}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {renamed.length > 0 && <p className={css.note}>{renamed.join("；")}</p>}
            {models.map((m) => (
              <details key={m.udm.name + m.binding.version} className={css.inner}>
                <summary>{models.length > 1 ? m.udm.name + " · " : ""}过程速率与动力学参数</summary>
                <dl className={css.list}>
                  {m.udm.processes.map((x) => (
                    <React.Fragment key={x.name}><dt>{x.name}</dt><dd>{prettyExpr(x.rate_expr)}</dd></React.Fragment>
                  ))}
                </dl>
                <dl className={css.list}>
                  {m.udm.parameters.map((x) => (
                    <React.Fragment key={x.name}><dt>{x.name}</dt><dd>{num(x.default_value).text} {x.unit}</dd></React.Fragment>
                  ))}
                </dl>
              </details>
            ))}
          </details>
        )}

        {s.transfers.map((g) => {
          const display = (editor.metadata?.transfer_display as Record<string, TransferDisplay> | undefined)?.[g.group];
          const edges = editor.edges.filter((e) => e.data?.kind === "transfer" && e.data.group === g.group);
          const order = edges.length ? [edges[0].source, ...edges.map((e) => e.target)] : [];
          const linear = edges.every((e, i) => i === 0 || e.source === edges[i - 1].target);
          const feeds = Object.entries(editor.metadata?.transfer_groups?.[g.group]?.bindings ?? {})
            .filter(([, b]) => !["source", "target"].includes(b.at))
            .map(([k, b]) => (display?.names?.[k] ?? k) + "取自" + nodeName(b.at));
          return (
            <details key={g.group} className={css.section}>
              <summary>
                {display?.label ?? "传质组 " + g.group}
                <small>{g.edges} 个界面 · {Object.keys(g.flux_g_h).length} 项通量</small>
              </summary>
              <p className={css.note}>
                {linear && order.length ? chain(order.map(nodeName)) : edges.map((e) => nodeName(e.source) + " → " + nodeName(e.target)).join("；")}
                {feeds.length > 0 && "。" + feeds.join("；")}
              </p>
              <p className={css.note}>{Object.keys(g.flux_g_h).map((k) => fields.get(k) && fields.get(k) !== k ? fields.get(k) : k).join("、")}</p>
            </details>
          );
        })}

        {s.flows.length > 0 && (
          <details className={css.section}>
            <summary>{words.flow}边<small>{hydraulic} 条 · 首点流量</small></summary>
            <Folded
              first={7}
              head={<tr><th>连接</th><th>规则</th><th className={css.n}>m³/h</th></tr>}
              rows={s.flows.map((f) => {
                const e = edge(f.id);
                const q = num(f.flow_rate);
                return (
                  <tr key={f.id}>
                    <td>{e ? nodeName(e.source) + " → " + nodeName(e.target) : f.id}</td>
                    <td>{ruleNames[e?.data?.flow_rule ?? "fixed"]}</td>
                    <td className={css.n} title={q.full}>{q.text}</td>
                  </tr>
                );
              })}
            />
          </details>
        )}

        {s.inlets.map((inlet) => (
          <details key={inlet.id} className={css.section}>
            <summary>
              {s.inlets.length > 1 ? nodeName(inlet.id) + " · " : ""}{words.inlet}{s.quantity_classes ? "首点读数" : "首点浓度"}
              <small>{Object.keys(inlet.concentrations).length} 个组分</small>
            </summary>
            <Folded
              first={5}
              rows={Object.entries(inlet.concentrations).map(([k, v]) => {
                const q = num(v - (s.quantity_classes?.[k]?.conversion.offset ?? 0));
                return (
                  <tr key={k}>
                    <td><code>{k}</code></td>
                    <td>{fields.get(k) && fields.get(k) !== k ? fields.get(k) : ""}</td>
                    <td className={css.n} title={q.full}>{q.text} {unit(k)}</td>
                  </tr>
                );
              })}
            />
          </details>
        ))}

        {s.quantity_classes && <details className={css.section}><summary>强度量 · 不计物料</summary>
          {Object.entries(s.quantity_classes).map(([key,f])=><p key={key}><strong>{key}</strong> · {f.unit}
            {f.unit!==s.units?.[key] && " → "+s.units?.[key]+"（+"+f.conversion.offset+"）"} · {classLabel(f)}</p>)}
        </details>}
        {!!s.quantity_kinds?.length && <details className={css.section}><summary>冻结计量定义</summary>
          {s.quantity_kinds.map(k=><div key={k.key}><strong>{k.label}</strong> · 基准 {k.base_unit} · 报表 {k.report_unit ?? k.base_unit}
            {k.units.map(u=><p key={u.symbol}>1 {u.symbol} = {u.factor} {k.base_unit}（{u.source}）</p>)}</div>)}
        </details>}
        <details className={css.section}>
          <summary>校验信息<small>用于复现与比对</small></summary>
          <div className={codes}>
            {parent && <CopyCode label="父运行" value={parent} />}
            {s.continuation && <CopyCode label="父状态" value={s.continuation.state_sha256} />}
            <CopyCode label="计算输入" value={review.job_sha256} />
            <span>计算环境</span>
            <span className={css.env}>{versions(review.worker_version)}</span>
            <span />
          </div>
        </details>
        {extras}
        {notice}
      </div>
      <footer className={css.foot}>
        <span className={css.meta}>
          积分容差 {num(p.tolerance).text}
          {p.max_step_h ? " · 内部最大步长 " + numText(p.max_step_h) + " h" : ""} · 超时 {review.time_limit_sec} 秒
        </span>
        {children}
      </footer>
    </aside>
  );
}
