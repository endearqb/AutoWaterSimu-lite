import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { activeSeries, fileColumns, flowScales, importSeries, maxFileBytes, timeScales } from "../shared/inlet-series.js";
import type { InputEntry } from "./ComponentInputs";
import type { GraphEdge, GraphNode } from "./canvasGraph";
import css from "./HydraulicInputs.module.css";
import { ruleLabelsOf, useWords } from "./vocabulary";

type Field = { key: string; unit: string; basis: string };
type Mapping = { key: string; column: string; unit: string };
type InputFile = { name: string; text: string; mapping: Mapping[]; interval_h?: number };
type Series = {
  window?: {start_index:number; end_index:number};
  columns: string[];
  units: string[];
  times_h: number[];
  values: number[][];
  source: { name: string; sha256: string; mapping: Mapping[] };
};
type Request = (op: string, body: Record<string, unknown>) => Promise<unknown>;
type Props = {
  kinds?:import("./QuantityKinds").QuantityKind[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  fields: Field[];
  catalog: InputEntry[];
  disabled: boolean;
  request: Request;
  preview: (ops: Record<string, unknown>[]) => void;
};
type Flow = {
  id: string;
  source: string;
  target: string;
  rule: string;
  flow_rate: number;
  min: number;
  max: number;
};
type Report =
  | { valid: false; error: { code: string; detail: string } }
  | {
      valid: true;
      hours: number;
      checked_times: number;
      time_h: number;
      flows: Flow[];
      counts: { fixed: number; inlet: number; balance: number };
      max_residual: number;
    };
const fmt = (v: number) => Number(v.toPrecision(8)).toString();
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function SliceInputs({saved,target,disabled,preview}: Pick<Props,"disabled"|"preview"> & {saved:Series;target:string}) {
  const last=saved.times_h.length-1;
  const start=saved.window?.start_index ?? 0, end=saved.window?.end_index ?? last;
  const [from,setFrom]=useState(String(start)), [to,setTo]=useState(String(end));
  const a=Number(from), b=Number(to);
  const valid=from!=="" && to!=="" && Number.isInteger(a) && Number.isInteger(b) && a>=0 && a<b && b<=last;
  const apply=(i:number,j:number)=>preview([{kind:"slice_forcing",id:target,start_index:i,end_index:j}]);
  return <details>
    <summary>原表样本 {start}–{end} · {fmt(saved.times_h[start])}–{fmt(saved.times_h[end])} h</summary>
    <form className={css.row} onSubmit={e=>{e.preventDefault(); if(valid && !disabled) apply(a,b);}}>
      <label>起始样本<input type="number" min={0} max={last-1} step={1} value={from} onChange={e=>setFrom(e.target.value)}/></label>
      <label>结束样本<input type="number" min={1} max={last} step={1} value={to} onChange={e=>setTo(e.target.value)}/></label>
      <output aria-live="polite">{valid ?
        fmt(saved.times_h[a])+"–"+fmt(saved.times_h[b])+" h · 段长 "+fmt(saved.times_h[b]-saved.times_h[a])+" h" :
        "样本按 0–"+last+" 编号，起点须早于终点"}</output>
      <Button size="sm" type="submit" disabled={disabled || !valid || (a===start && b===end)}>预览切片</Button>
      {saved.window && <Button size="sm" type="button" disabled={disabled} onClick={()=>apply(0,last)}>恢复整表</Button>}
    </form>
    <small>包含首尾样本。下一段从本段结束样本开始，运行时长请在设置中核对。</small>
  </details>;
}

function SeriesCurve({ s }: { s: Series }) {
  const words = useWords();
  const [field, choose] = useState("flow");
  const j = Math.max(0, s.columns.indexOf(field)),
    values = s.values.map((row) => row[j]);
  const min = Math.min(...values),
    max = Math.max(...values),
    end = s.times_h[s.times_h.length - 1];
  const points = values
    .map(
      (v, i) =>
        (4 + (392 * s.times_h[i]) / end).toFixed(2) +
        "," +
        (60 - (54 * (v - min)) / (max - min || 1)).toFixed(2),
    )
    .join(" ");
  return (
    <figure className={css.curve}>
      <figcaption>
        <label>
          曲线{" "}
          <select aria-label="曲线" value={s.columns[j]} onChange={(e) => choose(e.target.value)}>
            {s.columns.map((k) => (
              <option key={k} value={k}>
                {k === "flow" ? words.inlet + "流量" : k}
              </option>
            ))}
          </select>
        </label>
        <span>
          {fmt(min)} – {fmt(max)} {s.units[j]}
        </span>
      </figcaption>
      <svg viewBox="0 0 400 66" preserveAspectRatio="none" role="img" aria-label={s.columns[j] + " " + words.inlet + "曲线"}>
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <figcaption>
        <span>0 h</span>
        <span>
          {s.times_h.length} 点 · {fmt(end)} h
        </span>
      </figcaption>
    </figure>
  );
}

function InletEditor({ nodes, fields, kinds, catalog, disabled, request, preview }: Props) {
  const words = useWords();
  const inputs = nodes.filter((n) => n.type === "input");
  const [target, setTarget] = useState(inputs[0]?.id ?? "");
  const [file, setFile] = useState<InputFile | null>(null),
    [columns, setColumns] = useState<string[]>([]);
  const [entry, setEntry] = useState(""),
    [issue, setIssue] = useState(""),
    [loading, setLoading] = useState(false);
  const [interval, setInterval] = useState("");
  const sequence = useRef(0);
  const node = inputs.find((n) => n.id === target);
  async function load(source?: File, entryId = "") {
    const seq = ++sequence.current;
    setEntry(entryId);
    setFile(null);
    setIssue("");
    setLoading(true);
    try {
      let data: InputFile;
      if (source) {
        if (source.size > maxFileBytes) throw Error("请选择不超过 1 MiB 的 UTF-8 表格");
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          await source.arrayBuffer(),
        );
        const names = fileColumns(text);
        const mapping = [{ key: "time", unit: "h" }, { key: "flow", unit: "m³/h" }, ...fields].map(
          ({ key, unit }) => ({ key, unit, column: names.includes(key) ? key : "" }),
        );
        data = { name: source.name, text, mapping };
      } else if (entryId) data = (await request("forcing-file", { entry_id: entryId })) as InputFile;
      else return;
      const names = fileColumns(data.text);
      if (seq === sequence.current) {
        setColumns(names);
        setFile(data);
        setInterval(data.interval_h === undefined ? "" : String(data.interval_h));
      }
    } catch (err) {
      if (seq === sequence.current) setIssue(message(err));
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }
  const incoming = useMemo(() => {
    if (!file) return {};
    try {
      const source = { ...file, interval_h: interval.trim() ? Number(interval) : undefined };
      return { series: importSeries(source, fields, "", kinds, Number(node?.data.volume ?? 1)) as Series, source };
    } catch (err) {
      return { error: message(err) };
    }
  }, [file, fields, kinds, interval, node]);
  function change(i: number, k: "column" | "unit", v: string) {
    if (file) setFile({ ...file, mapping: file.mapping.map((m, j) => (j === i ? { ...m, [k]: v } : m)) });
  }
  const saved = node?.forcing as Series | undefined;
  if (!node) return <p>先添加{words.inlet}节点。</p>;
  return (
    <div className={css.block} aria-label={words.inlet + "时间序列"}>
      <div className={css.row}>
        <label>
          {words.inlet}节点{" "}
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {inputs.map((n) => (
              <option key={n.id} value={n.id}>
                {String(n.data.label || n.id)}
              </option>
            ))}
          </select>
        </label>
        <span>{saved ? saved.source.name : "常数" + words.inlet}</span>
        {saved && (
          <Button
            variant="outline"
            className={css.restoreButton}
            disabled={disabled}
            onClick={() => preview([{ kind: "clear_forcing", id: target }])}
          >
            恢复常数{words.inlet}
          </Button>
        )}
      </div>
      <div className={css.row}>
        <label>
          标准{words.inlet}{" "}
          <select value={entry} onChange={(e) => void load(undefined, e.target.value)}>
            <option value="">选择文件</option>
            {catalog
              .filter((c) => c.kind === "forcing")
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
          </select>
        </label>
        <label>
          本地{words.inlet}文件{" "}
          <input
            type="file"
            accept=".csv,.tsv,.txt,text/plain,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void load(f);
            }}
          />
        </label>
      </div>
      {loading && <p role="status">正在读取{words.inlet}文件…</p>}
      {file && (
        <details key={entry || file.name} open={!entry || undefined}>
          <summary>文件列与单位 · {file.name}</summary>
          <table className={css.table}>
            <thead>
              <tr>
                <th>项目量</th>
                <th>文件列</th>
                <th>原单位</th>
              </tr>
            </thead>
            <tbody>
              {file.mapping.map((m, i) => (
                <tr key={m.key}>
                  <th>{m.key}</th>
                  <td>
                    <select
                      aria-label={m.key + " 文件列"}
                      value={m.column}
                      onChange={(e) => change(i, "column", e.target.value)}
                    >
                      <option value="">选择列</option>
                      {columns.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {["time", "flow"].includes(m.key) ? (
                      <select
                        aria-label={m.key + " 原单位"}
                        value={m.unit}
                        onChange={(e) => change(i, "unit", e.target.value)}
                      >
                        {Object.keys(m.key === "time" ? timeScales : flowScales).map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        aria-label={m.key + " 原单位"}
                        value={m.unit}
                        onChange={(e) => change(i, "unit", e.target.value)}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <label>
            声明等间隔 (h，可选){" "}
            <input
              type="number"
              min="0"
              step="any"
              value={interval}
              onChange={(e) => setInterval(e.target.value)}
            />
          </label>
        </details>
      )}
      {!file && saved && (
        <details>
          <summary>已用文件与列映射</summary>
          <p>
            SHA-256 <code>{saved.source.sha256}</code>
          </p>
          <table className={css.table}>
            <thead>
              <tr>
                <th>文件列</th>
                <th>项目量</th>
                <th>单位换算</th>
              </tr>
            </thead>
            <tbody>
              {saved.source.mapping.map((m) => (
                <tr key={m.key}>
                  <th>{m.column}</th>
                  <td>{m.key}</td>
                  <td>
                    {m.unit} → {m.key === "time" ? "h" : saved.units[saved.columns.indexOf(m.key)]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {(issue || incoming.error) && <p role="alert">{issue || incoming.error}</p>}
      {saved && !file && <SliceInputs key={target} target={target} saved={saved} preview={preview} disabled={disabled}/>}
      {(incoming.series || (!file && saved)) && <SeriesCurve s={incoming.series || activeSeries(saved)} />}
      {file && (
        <Button
          variant="primary"
          disabled={disabled || !incoming.source}
          onClick={() =>
            incoming.source && preview([{ kind: "import_forcing", id: target, file: incoming.source }])
          }
        >
          预览导入{words.inlet}
        </Button>
      )}
    </div>
  );
}

export default function HydraulicInputs(props: Props) {
  const { nodes, edges, disabled, request, preview } = props;
  const words = useWords();
  const [rules, setRules] = useState<Record<string, string>>({}),
    [rates, setRates] = useState<Record<string, string>>({});
  const [hours, setHours] = useState(""),
    [time, setTime] = useState("0"),
    [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(""),
    [checking, setChecking] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (report || error) status.current?.scrollIntoView({ block: "nearest" });
  }, [report, error]);
  const hydraulic = edges.filter((e) => e.data?.kind !== "transfer");
  const name = (id: string) => String(nodes.find((n) => n.id === id)?.data.label ?? id);
  const rule = (e: GraphEdge) => rules[e.id] ?? e.data?.flow_rule ?? "fixed";
  const changes = hydraulic
    .filter(
      (e) =>
        rule(e) !== (e.data?.flow_rule ?? "fixed") ||
        (rule(e) !== "balance" &&
          rates[e.id] !== undefined &&
          Number(rates[e.id]) !== Number(e.data?.flow_rate)),
    )
    .map((e) => ({
      kind: "set_flow_rule",
      id: e.id,
      rule: rule(e),
      ...(rule(e) !== "balance" && rates[e.id] !== undefined ? { flow_rate: Number(rates[e.id]) } : {}),
    }));
  const badValue = hydraulic.some(
    (e) =>
      rule(e) !== "balance" &&
      rates[e.id] !== undefined &&
      (rates[e.id].trim() === "" || !Number.isFinite(Number(rates[e.id])) || Number(rates[e.id]) < 0),
  );
  async function check() {
    setChecking(true);
    setError("");
    setReport(null);
    try {
      setReport(
        (await request("hydraulic-check", {
          time_h: Number(time),
          ...(hours.trim() ? { hours: Number(hours) } : {}),
        })) as Report,
      );
    } catch (err) {
      setError(message(err));
    } finally {
      setChecking(false);
    }
  }
  return (
    <section className={css.panel} aria-label={words.inlet + "与" + words.volume}>
      <InletEditor {...props} />
      <details className={css.block}>
        <summary>{words.flow}边规则 · {hydraulic.length} 条</summary>
        <table className={css.table} aria-label="边流量规则">
          <thead>
            <tr>
              <th>连接</th>
              <th>规则</th>
              <th>常数 (m³/h)</th>
            </tr>
          </thead>
          <tbody>
            {hydraulic.map((e) => (
              <tr key={e.id}>
                <th>
                  {name(e.source)} → {name(e.target)}
                </th>
                <td>
                  <select
                    aria-label={e.id + " 流量规则"}
                    value={rule(e)}
                    onChange={(ev) => setRules({ ...rules, [e.id]: ev.target.value })}
                  >
                    {Object.entries(ruleLabelsOf(words))
                      .filter(
                        ([k]) => k !== "inlet" || nodes.some((n) => n.id === e.source && n.type === "input"),
                      )
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                </td>
                <td>
                  {rule(e) === "balance" ? (
                    "—"
                  ) : (
                    <input
                      aria-label={e.id + " 常数流量"}
                      type="number"
                      min="0"
                      step="any"
                      value={rates[e.id] ?? e.data?.flow_rate ?? ""}
                      onChange={(ev) => setRates({ ...rates, [e.id]: ev.target.value })}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {changes.length > 32 && <p role="alert">每次可确认最多 32 条规则。</p>}
        <Button
          size="sm"
          disabled={disabled || badValue || !changes.length || changes.length > 32}
          onClick={() => preview(changes)}
        >
          预览流量规则
        </Button>
      </details>
      <div className={css.block}>
        <div className={css.row}>
          <label>
            预检时长 (h){" "}
            <input
              type="number"
              min="0"
              step="any"
              placeholder="全时段"
              value={hours}
              onChange={(e) => {
                setHours(e.target.value);
                setReport(null);
              }}
            />
          </label>
          <label>
            查询时刻 (h){" "}
            <input
              type="number"
              min="0"
              step="any"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                setReport(null);
              }}
            />
          </label>
          <Button
            variant="primary"
            disabled={checking || !time.trim() || changes.length > 0}
            onClick={() => void check()}
          >
            {checking ? "正在核对…" : "预检" + words.volume}
          </Button>
        </div>
        {(error || report?.valid === false) && (
          <p ref={status} role="alert">
            {error || (report?.valid === false ? report.error.detail : "")}
          </p>
        )}
        {report?.valid && (
          <>
            <p ref={status} role="status">
              {report.checked_times} 个时刻 · 固定 {report.counts.fixed} · 跟随 {report.counts.inlet} · 平衡{" "}
              {report.counts.balance} · 最大{words.volume}残差 {fmt(report.max_residual)} m³/h
            </p>
            <table className={css.table} aria-label={words.volume + "预检结果"}>
              <thead>
                <tr>
                  <th>连接</th>
                  <th>{report.time_h} h (m³/h)</th>
                  <th>全时段范围 (m³/h)</th>
                </tr>
              </thead>
              <tbody>
                {report.flows.map((e) => (
                  <tr key={e.id}>
                    <th>
                      {name(e.source)} → {name(e.target)}
                    </th>
                    <td>{fmt(e.flow_rate)}</td>
                    <td>
                      {fmt(e.min)} – {fmt(e.max)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
