// Raw saved points, frozen UDM models and frozen input differences for the result card, and the
// chat card for result queries made by the agent.
import React, { useState, useEffect, useRef } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { WeatherResult } from "./Bsm1WeatherReport";
import type { Cell, Comparison, Source } from "./resultData";
import { StatisticRows } from "./WindowStatistics";
import { weatherNames } from "../shared/bsm1-weather.js";
const Verification = React.createContext(0);
const label: Record<string,string> = { node: "节点读数", effluent: "出水读数", edge: "水力边变换后读数", load: "瞬时负荷", transfer: "传质通量" };
const pretty = (n) =>
  n == null ? "未定义" : Number(n.toPrecision(8)).toString();
const query = (obj) =>
  Object.fromEntries(
    Object.entries(obj).filter(
      ([, v]) => v !== undefined && v !== null && v !== "",
    ),
  );
function useRequest(request, op, args, allPages = false) {
  const revision = React.useContext(Verification);
  const key = JSON.stringify(args),
    ref = useRef(request);
  ref.current = request;
  const [state, set] = useState(null);
  useEffect(() => {
    if (args === null) return;
    const c = new AbortController();
    async function load() {
      const value = await ref.current(op, args, c.signal);
      if (allPages && value.truncated) {
        let cursor = value.next_cursor;
        while (cursor && !c.signal.aborted) {
          const next = await ref.current(op, { ...args, cursor }, c.signal);
          value.rows.push(...next.rows);
          cursor = next.next_cursor;
        }
      }
      return value;
    }
    load().then(
      (value) => {
        if (!c.signal.aborted) set({ key, revision, value });
      },
      (err) => {
        if (!c.signal.aborted) set({ key, revision, error: err.message });
      },
    );
    return () => c.abort();
  }, [key, op, allPages, revision]);
  if (state?.key !== key) return {};
  // Keep only the controls mounted while refreshing. Numeric values always await verification.
  if (
    state.revision !== revision &&
    op !== "run-list" &&
    args?.mode !== "catalog"
  )
    return {};
  return state;
}
function Alert({ error }) {
  return error ? <p role="alert">{error}</p> : null;
}
type Request = (op: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export function RawPoint({ data }: { data: { request: Request; base: Record<string, unknown>; index: number } }) {
  const [cursor, setCursor] = useState(null);
  const { request, base, index } = data;
  const s = useRequest(
    request,
    "run-result",
    query({ ...base, mode: "evidence", index, cursor, limit: 20 }),
  );
  const v = s.value;
  return (
    <section className="aw-origin" aria-label="原始数据点">
      <h4>原始数据点 · #{index}</h4>
      <Alert error={s.error} />
      {v && (
        <>
          <p>
            {v.point.time_h} h · {v.selection.component} ·{" "}
            {label[v.selection.metric]} · {v.selection.unit}
          </p>
          <dl className="aw-point-values" data-testid="exact-value">
            <div><dt>{v.sources.length > 1 ? "基准 A" : "当前工况"}</dt><dd>{String(v.point.a ?? "总流量为零")}</dd></div>
            {v.sources.length > 1 && <>
              <div><dt>对照 B</dt><dd>{String(v.point.b ?? "总流量为零")}</dd></div>
              <div><dt>差值 B−A</dt><dd>{String(v.point.delta ?? "未定义")}</dd></div>
            </>}
          </dl>
          {v.sources.map((src, i) => (
            <details key={i}>
              <summary>
                工况 {i ? "B" : "A"} · {src.run_id}
              </summary>
              <code>
                {src.job_id}
                <br />
                {src.artifact_id}
                <br />
                {src.object_key}
                <br />
                {src.sha256}
                <br />
                job.json · {src.job_sha256}
                <br />
                /timestamps/{i ? v.point.b_index : v.point.index}
              </code>
              {src.model_family === "udm" && (
                <FrozenUdm request={request} src={src} />
              )}
            </details>
          ))}
          {v.rows.map((r, i) => (
            <div className="aw-operand" key={i}>
              <strong>
                {r.side} · #{r.index} · {r.edge_id ?? r.node_id}
              </strong>
              {r.flux_path ? <>
                <code>{r.flux_path} = {r.flux ?? r.flux_g_h} {r.flux_unit ?? "g/h"}</code>
                <span>{r.source_id} → {r.target_id} · {r.formula}</span>
                <code>job.json {r.formula_path}</code>
              </> : <code>
                {r.concentration_path} ={" "}
                {r.source_concentration ?? r.concentration} {r.concentration_unit ?? v.selection.unit}
              </code>}
              {r.edge_id && !r.flux_path && (
                <>
                  <code>
                    {r.flow_path} = {r.flow_m3_h} m³/h
                  </code>
                  <code>
                    job.json {r.transform_path} · a={r.a}, b={r.b}
                  </code>
                  <span>
                    边界浓度 {r.edge_concentration ?? r.edge_concentration_mg_L} {r.concentration_unit ?? "mg/L"} · 负荷{" "}
                    {r.load ?? r.load_mol_h ?? r.load_kg_h} {r.load_unit ?? "kg/h"}
                  </span>
                </>
              )}
            </div>
          ))}
          <Pager first={cursor ? () => setCursor(null) : null} more={v.truncated ? () => setCursor(v.next_cursor) : null} firstLabel="原始项首页" moreLabel="更多原始项" />
        </>
      )}
    </section>
  );
}
/** Paging through a long frozen list: back to its first page, or on to the next. */
function Pager({ first, more, firstLabel, moreLabel }: { first: (() => void) | null; more: (() => void) | null; firstLabel: string; moreLabel: string }) {
  if (!first && !more) return null;
  return (
    <div className="aw-pager" data-dsh-control>
      {first && (
        <Button variant="ghost" size="sm" onClick={first}>
          {firstLabel}
        </Button>
      )}
      {more && (
        <Button variant="outline" size="sm" onClick={more}>
          {moreLabel}
        </Button>
      )}
    </div>
  );
}
function FrozenUdm({ request, src }) {
  const [cursor, setCursor] = useState(null);
  const { value, error } = useRequest(
    request,
    "run-result",
    query({
      mode: "udm",
      run_id: src.run_id,
      expected_hash: src.sha256,
      cursor,
      limit: 20,
    }),
  );
  return (
    <details>
      <summary>本次运行的 UDM 公式与参数</summary>
      <Alert error={error} />
      {value?.rows.map((r, i) => (
        <p key={i}>
          {r.node_id} · {r.field} · {r.name ?? r.value ?? r.local_var}
          {r.field === "模型" && " · v" + r.version}
          {r.field === "中间变量" && " = " + r.expr + (r.unit ? " · " + r.unit : "")}
          {r.field === "过程" &&
            " · " +
              r.rate_expr +
              " · " +
              Object.entries(r.stoich_expr ?? r.stoich ?? {})
                .map(([k, v]) => k + " " + v)
                .join("，")}
          {r.field === "参数" &&
            " = " +
              (r.override ?? r.default_value) +
              " " +
              r.unit +
              " · " +
              r.source + (r.runtime_unit ? " · 求解值 " + r.runtime_value + " " + r.runtime_unit : "")}
          {r.field === "绑定" && " → " + r.canonical_var}
        </p>
      ))}
      <Pager first={cursor ? () => setCursor(null) : null} more={value?.truncated ? () => setCursor(value.next_cursor) : null} firstLabel="首页" moreLabel="更多模型项" />
    </details>
  );
}
export function Diff({ request, base, letterOf }: { request: Request; base: Record<string, unknown>; letterOf?: (runId: string) => string | undefined }) {
  const [cursor, set] = useState(null),
    q = query({
      mode: "inputs",
      run_id: base.run_id,
      compare_run_id: base.compare_run_id,
      expected_hash: base.expected_hash,
      compare_hash: base.compare_hash,
      compare_run_ids: base.compare_run_ids,
      compare_hashes: base.compare_hashes,
      cursor,
      limit: 15,
    });
  const { value, error } = useRequest(request, "run-result", q);
  return (
    <details className="aw-diff">
      <summary>冻结输入差异{value ? " · " + value.total_rows : ""}</summary>
      <Alert error={error} />
      {value?.rows.map((r) => (
        <p key={(r.compare_run_id ?? "") + r.field}>
          {letterOf && r.compare_run_id && <b>{(letterOf(r.compare_run_id) ?? r.compare_run_id.slice(0, 8)) + " · "}</b>}
          <code>{r.field}</code>
          <br />
          {String(r.a ?? "缺失")} → {String(r.b ?? "缺失")}
        </p>
      ))}
      {value?.total_rows === 0 && <p>计算输入相同</p>}
      {value?.comparisons?.filter((c: Comparison) => c.status !== "ok").map((c: Comparison) => <p key={c.run_id}>{(letterOf?.(c.run_id) ?? c.run_id.slice(0, 8)) + " · " + (c.reason ?? c.code)}</p>)}
      <Pager first={cursor ? () => set(null) : null} more={value?.truncated ? () => set(value.next_cursor) : null} firstLabel="差异首页" moreLabel="更多差异" />
    </details>
  );
}
export function ResultCard({ phase, block, open }) {
  if (phase !== "result") return <span>正在查询仿真结果…</span>;
  let v;
  try {
    v = JSON.parse(block.content?.find((c) => c.type === "text")?.text);
  } catch {
    return <span>结果查询回执不可用</span>;
  }
  if (!v.ok)
    return (
      <span>
        结果查询 · {v.error} · {v.detail}
      </span>
    );
  if ((v.mode === "bsm1_weather" || v.mode === "bsm1_dry") && v.benchmark && Array.isArray(v.rows)) {
    const { benchmark, rows: samples } = v as WeatherResult;
    return <details open className="aw-result-card">
      <summary>{weatherNames[benchmark.weather]} · {benchmark.reference_mode === "layer" ? "逐组分参考" : "IWA C 参考"}</summary>
      <p>氨氮 {benchmark.nh.matched}/{benchmark.points} · TSS {benchmark.tss.matched}/{benchmark.points}</p>
      {samples.length === 1 && <p>第 {samples[0].index} 点 · {samples[0].time_h} h · 氨氮 {pretty(samples[0].nh)} mg N/L · TSS {pretty(samples[0].tss)} mg/L
        {samples[0].flow_m3_h !== undefined && <> · 出水流量 {pretty(samples[0].flow_m3_h)} m³/h</>}</p>}
    </details>;
  }
  if (!v.selection) return <span>结果查询 · {v.returned_rows} / {v.total_rows} 条记录</span>;
  if (v.mode==="aggregate") {
    const s=v.selection;
    return <details open className="aw-result-card">
      <summary>时间窗统计 · {s.object_id} · {s.component} · {s.from_h}–{s.to_h} h</summary>
      <StatisticRows result={v} metric={s.metric}/>
    </details>;
  }
  if (Array.isArray(v.selection.components) && Array.isArray(v.rows)) {
    const s=v.selection;
    const keys:string[]=s.components.slice(0,4);
    type Reading={index?:number;time_h?:number;node_id?:string;role?:string;volume?:number;values:Record<string,number|null>};
    const samples:Reading[]=v.rows.slice(0,5);
    const source:Source=v.sources[0];
    return <details open className="aw-result-card">
      <summary>{v.mode==="state" ? "全图状态" : label[s.metric]+" · "+s.object_id} · {s.components.length} 个组分 · {v.total_rows} 条记录</summary>
      {samples.map(r=><div key={r.node_id??r.index}>
        <span>{r.node_id && r.node_id+" · "}{r.time_h??s.time_h} h · 点 {r.index??s.index}
          {r.volume!==undefined && <> · {pretty(r.volume)} {s.volume_unit}</>}
          {keys.map(k=><span key={k}> · {k} {pretty(r.values[k])} {s.units[k]}</span>)}</span>
        <Button variant="outline" size="sm" data-dsh-control onClick={()=>open({
          run_id:source.run_id, model_id:source.model_id, expected_hash:source.sha256,
          metric:s.metric??(r.role==="outlet"?"effluent":"node"), object_id:r.node_id??s.object_id,
          component:keys[0], index:r.index??s.index,
        })}>查看此点</Button>
      </div>)}
      {(v.total_rows>samples.length || s.components.length>keys.length) &&
        <small>本页预览 {samples.length} 条，每条显示前 {keys.length} 个组分。</small>}
    </details>;
  }
  const rows = v.point
    ? [v.point]
    : v.rows.filter((r) => Number.isInteger(r.index));
  if (!rows.length)
    return (
      <span>
        结果查询 · {v.returned_rows} / {v.total_rows} 条记录
      </span>
    );
  return (
    <details open className="aw-result-card">
      <summary>
        结果查询 · {v.selection.component} · {label[v.selection.metric]}
      </summary>
      {rows.map((r, i) => (
        <div key={i}>
          <span>
            {r.time_h} h ·{" "}
            {Array.isArray(r.groups)
              ? ["A " + pretty(r.a), ...r.groups.map((c: Cell, k: number) => "BCDEF"[k] + (c && "value" in c ? "−A " + pretty(c.delta) : c?.status === "ended" ? " 已止" : c?.status === "not_started" ? " 未始" : " —"))].join(" · ")
              : r.delta !== undefined
                ? "B−A " + pretty(r.delta)
                : "A " + pretty(r.a)}{" "}
            {v.selection.unit}{" "}
          </span>
          <Button
            variant="outline"
            size="sm"
            data-dsh-control
            onClick={() =>
              open(
                query({
                  ...v.selection,
                  run_id: v.sources[0].run_id,
                  expected_hash: v.sources[0].sha256,
                  ...(v.comparisons
                    ? {
                        compare_run_ids: v.sources.slice(1).map((s: Source) => s.run_id),
                        ...(v.sources.slice(1).every((s: Source) => s.sha256) && { compare_hashes: v.sources.slice(1).map((s: Source) => s.sha256) }),
                      }
                    : { compare_run_id: v.sources[1]?.run_id, compare_hash: v.sources[1]?.sha256 }),
                  index: r.index,
                  model_id: v.sources[0].model_id,
                }),
              )
            }
          >
            查看原始数据 #{r.index}
          </Button>
        </div>
      ))}
    </details>
  );
}
