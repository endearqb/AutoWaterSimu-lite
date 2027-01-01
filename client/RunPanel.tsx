// Floating bottom simulation action bar (after AutoWaterSimu's SimulationActionPlate):
// merges compute environment status, simulation settings, preflight/confirm review,
// latest run status, and direct result entry over the bottom of the canvas.
import React, { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import clsx from "clsx";
import { Button, SegmentedControl, StateDot, Switch, Tooltip, type StateDotState } from "@deepseek-ai/dsh-client-ui-primitives";
import { SetupDrawerBody, useSetup, type SetupProps } from "./SetupPanel";
import { Cell } from "./upstream/DataPanel";
import CopyText from "./CopyText";
import { mergeLatest, type RunPage, type BatchItem } from "./runPages";
import BatchGlow, { batchLit } from "./BatchGlow";
import { BatchProgress } from "./BatchProgress";
import RunGlow, { useRunGlowPreference } from "./RunGlow";
import RunReviewCard, { ContinuationPoint, type RunReview } from "./RunReview";
import { num, numText } from "./readable";
import ContinuationCheck from "./ContinuationCheck";
import { RunScenarios, SaveScenario } from "./RunScenarios";
import type { HostError } from "./api";
import type { Graph } from "./canvasGraph";
import type { Capacity } from "./CapacityReadout";
import glass from "./liquidGlass.module.css";
import css from "./RunPanel.module.css";
import { weatherNames, weatherOf } from "../shared/bsm1-weather.js";
import { defaultSettings } from "../shared/solver-settings.js";
import { computeRevision } from "../shared/document.js";
import { useWords } from "./vocabulary";
type Weather = keyof typeof weatherNames;

type RunSummary = {
  sim_batch_id?:string; case_id?:string;
  scenario?:{name:string};
  continuation?:import("./RunReview").Continuation;
  benchmark?: string;
  run_id: string;
  status: string;
  revision: number;
  created_at: string;
};

type StateIssue = {
  kind: string; node_id: string; component: string | null; unit: string; time_h: number;
  index: number; value: number | string; threshold: number | null;
};
type Accuracy = {
  requested_atol: number; requested_rtol: number; local_tolerance: number; nfev: number;
  reason: string; first_discarded?: StateIssue;
  attempts: {status: string; tolerance: number; nfev: number; elapsed_ms: number; max_grid_fraction?: number; issue?: StateIssue}[];
};

type RunRecord = {
  compute_revision?: number;
  grid_accuracy?: Accuracy;
  job_sha256:string;
  scenario?:{name:string};
  continuation?:import("./RunReview").Continuation;
  model_id: string;
  benchmark?: string;
  run_id: string;
  status: string;
  source_revision: number;
  dsh_job_id?: string;
  output?: { grid_accuracy?: Accuracy; can_start_dry?: boolean; can_start_wet?: boolean; dry_parent_id?: string; points: number; object_key?: string; weather_reference_error?:string };
  error?: { code: string; message: string; context?: StateIssue };
  created_at?: string;
  finished_at?: string;
  time_limit_sec?: number;
  engine?: string;
};

function stateIssue(point: StateIssue) {
  const rule = point.kind === "nonfinite" ? "须为有限值" :
    point.kind === "nonpositive_volume" ? "须大于 0" : "下限 " + point.threshold;
  return "保存点 " + point.index + " · " + point.time_h + " h · " + point.node_id + " / " +
    (point.component ?? "容积") + " = " + point.value + " " + point.unit + " · " + rule;
}

function SolverLog({run}: {run: RunRecord}) {
  const grid = run.output?.grid_accuracy ?? run.grid_accuracy;
  if (!grid?.attempts) return ["succeeded", "failed"].includes(run.status) ? <p>逐轮积分记录 · 未记录</p> : null;
  const reasons: Record<string, string> = {converged:"已收敛", invalid_state:"状态越界", integration_failed:"积分失败",
    precision_limit:"达到精度下限", refinement_limit:"达到加密上限", invalid_error:"误差非有限"};
  return <details>
    <summary>稀疏 BDF · {reasons[grid.reason]} · {grid.attempts.length} 轮</summary>
    <p>请求 atol {grid.requested_atol} · rtol {grid.requested_rtol} · 实际 {grid.local_tolerance} · 求值 {grid.nfev} 次</p>
    {grid.first_discarded && <p>首次丢弃 · {stateIssue(grid.first_discarded)}</p>}
    {grid.attempts.map((r,i) => <p key={i}>第 {i+1} 轮 · {r.status === "discarded" ? "丢弃" : r.status === "failed" ? "失败" : "有效"}
      {" · 容差 "}{r.tolerance} · {r.elapsed_ms} ms · 求值 {r.nfev} 次 · 误差占允差 {r.max_grid_fraction?.toPrecision(4) ?? "无可比较点"}
      {r.issue && <><br/>{stateIssue(r.issue)}</>}</p>)}
  </details>;
}

type Notice = {
  title: string;
  state?: string;
  tone: "bad" | "warn";
  why: string;
  code?: string;
  facts?: [string, string][];
  actions: [string, () => void, "primary" | "outline" | "ghost"][];
  close: () => void;
};

type CheckedStamp = { id: string; status: string; time: string };

export type RunControlsHandle = { prepare: () => void; batch: (id:string) => void };

export interface RunPanelModel {
  udm_workspace?: import("./udmModel").UdmWorkspace;
  project_id: string;
  revision: number;
  compute_revision?: number;
  model_family: string;
  editor: {
    nodes?: {id?:string; forcing?:unknown; volume_mode?:string}[];
    edges: { data?: { kind?: string; flow_rule?:string } }[];
    metadata?: {
      asm1_variant?: string;
      component_schema?: {unit?:string; quantity_classes?: unknown};
      calculationParameters?: Record<string, unknown>;
    };
  };
}

interface RunPanelProps {
  authorizationRevision?: number;
  model: RunPanelModel;
  capacity: Capacity;
  generation: number;
  request: (op: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
  onResult?: (runId: string) => void;
  controls: React.Ref<RunControlsHandle>;
  configureUdm?: () => void;
  inspectBinding?:(id:string)=>void;
  locateNode?: (id: string, component: string | null) => void;
  repairInput?: (field: "components" | "initial") => void;
  setup?: SetupProps;
  hasInspector?: boolean;
  /** A sheet covers the bottom of the canvas; the bar steps aside until it closes. */
  covered?: boolean;
  onSettingCommit?: (key: string, value: unknown, revision: number) => Promise<unknown>;
}

const labels: Record<string, string> = {
  preparing: "准备中",
  running: "运行中",
  stopping: "正在停止",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已停止",
  timed_out: "超时",
  interrupted: "宿主中断",
};

type CalcParam = "hours" | "steps_per_hour" | "tolerance" | "solver_method" | "max_step_h";
const calcParamLabels: Record<CalcParam, string> = {
  hours: "计算时长",
  steps_per_hour: "每小时步数",
  tolerance: "积分容差",
  max_step_h: "内部最大步长",
  solver_method: "方法",
};
const calcParamUnits: Partial<Record<CalcParam, string>> = { hours: "h", steps_per_hour: "步" };
const liveStatuses = ["preparing", "running", "stopping"];
const failedStatuses = ["failed", "timed_out", "interrupted"];

/** Elapsed time as m:ss, or h:mm:ss past an hour. */
function clock(ms: number) {
  const t = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + sec : m + ":" + sec;
}

function spanOf(r: { created_at?: string; finished_at?: string }) {
  const a = Date.parse(r.created_at ?? ""), b = Date.parse(r.finished_at ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

function runStateDot(status: string | undefined): StateDotState {
  if (!status) return "idle";
  if (status === "succeeded") return "done";
  if (["preparing", "running", "stopping"].includes(status)) return "ongoing";
  if (["failed", "timed_out", "interrupted"].includes(status)) return "error";
  return "warning";
}

/** Today's runs show the clock time; older ones add the date. */
function shortTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { month: "numeric", day: "numeric" }) + " " + time;
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={css.icon}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function SetupBridge({
  props,
  onChange,
}: {
  props: SetupProps;
  onChange: (ctrl: ReturnType<typeof useSetup>) => void;
}) {
  const ctrl = useSetup(props);
  useEffect(() => {
    onChange(ctrl);
  }, [ctrl.status, ctrl.file, ctrl.err, ctrl.busy, ctrl.workspaceDirectory]);
  return null;
}

export default function RunPanel({
  authorizationRevision,
  model,
  capacity,
  generation,
  request,
  onResult,
  controls,
  configureUdm,
  inspectBinding,
  repairInput,
  locateNode,
  setup: setupProps,
  hasInspector,
  covered,
  onSettingCommit,
}: RunPanelProps) {
  const [timeoutText, setTimeoutText] = useState("600");
  const [glowOn, setGlowOn] = useRunGlowPreference();
  const words = useWords();
  const [review, setReview] = useState<RunReview | null>(null);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [{runs:list,total},setPage]=useState<RunPage<RunSummary>>({runs:[],total:0});
  const [batchId,selectBatch]=useState("");
  const [batches,setBatches]=useState<BatchItem[]>([]);
  const [completed,setCompleted]=useState<BatchItem[]>([]);
  const watchedBatches=useRef<BatchItem[]>([]);
  const batch=batchLit(batches);
  const [paging,setPaging]=useState(false);
  const earlier=useRef<AbortController | null>(null);
  async function loadEarlier(){
    const before=list.at(-1)?.run_id;
    if (!before || earlier.current) return;
    const controller=earlier.current=new AbortController();
    setPaging(true);
    try {
      const next=await request("run-list",{before},controller.signal) as RunPage<RunSummary>;
      if (!controller.signal.aborted) setPage(old=>old.runs.at(-1)?.run_id===before ?
        {total:next.total,runs:[...old.runs,...next.runs]}:old);
    } catch (e) {if (!controller.signal.aborted) setErr(e instanceof Error?e.message:String(e));}
    finally {if (!controller.signal.aborted) {setPaging(false);earlier.current=null;}}
  }
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<"setup" | "history" | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [setupCtrl, setSetupCtrl] = useState<ReturnType<typeof useSetup> | null>(null);
  // Runs seen in progress here: only their failure or completion is announced on the bar.
  const watched = useRef(new Set<string>());
  const [dismissed, setDismissed] = useState("");
  const [done, setDone] = useState<{ id: string; revision: number; points: number; took: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const solverId = useId();

  const calcParams: Record<string, unknown> = { ...defaultSettings(model.model_family), ...model.editor.metadata?.calculationParameters };
  const engine = "numpy";
  const seconds = Number(timeoutText);
  const validSeconds = Number.isInteger(seconds) && seconds >= 1 && seconds <= 600;
  const timeoutHint = useId();
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const [staleMessage,setStaleMessage] = useState("");
  const boundVersions = [...new Set(Object.values(model.udm_workspace?.bindings ?? {}).map(b=>"v"+b.version))];

  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(
      () => setExpiredId(review.run_id),
      Math.max(0, review.expires_at - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [review]);

  const [checked, setChecked] = useState<CheckedStamp | null>(null);
  const selection = useRef("");
  const followLatest = useRef(true);
  const epoch = useRef(0);
  const action = useRef<AbortController | null>(null);
  const active = useRef(false);
  const started = useRef("");
  const open = useRef(onResult);
  open.current = onResult;
  const last = useRef(request);
  last.current = request;
  const timeoutInput = useRef<HTMLInputElement>(null);
  const plate = useRef<HTMLDivElement>(null);

  // The save notice and React Flow controls are siblings of this overlay.
  // Reserve just the bar height, never the transient drawers above it.
  useEffect(() => {
    const element = plate.current;
    const workspace = element?.closest<HTMLElement>(".aw-workspace");
    if (!element || !workspace) return;
    const observer = new ResizeObserver(() => {
      workspace.style.setProperty("--aw-run-bar-height", element.offsetHeight + "px");
    });
    observer.observe(element, { box: "border-box" });
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--aw-run-bar-height");
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    let reading = false;
    let verified = "";
    let lastList = 0;
    const pollController = new AbortController();
    async function poll() {
      if (reading || document.hidden || action.current) return;
      if (!active.current && lastList && !plate.current?.checkVisibility() && Date.now()-lastList < 6000) return;
      lastList = Date.now();
      reading = true;
      try {
        const seq = epoch.current;
        const page = await last.current("run-list",{},pollController.signal) as RunPage<RunSummary> & {batches?:BatchItem[]};
        if (!mounted || seq !== epoch.current) return;
        const {runs,batches:current=[]}=page;
        const ended=watchedBatches.current.filter(b=>!current.some(n=>n.sim_batch_id===b.sim_batch_id));
        if (ended.length) {
          const info=await last.current("run-batches",{},pollController.signal) as {batches:BatchItem[]};
          if (!mounted || seq!==epoch.current) return;
          const finished=info.batches.filter(b=>b.terminal && ended.some(n=>n.sim_batch_id===b.sim_batch_id));
          setCompleted(old=>[...finished,...old]);
        }
        watchedBatches.current=current;
        setBatches(current);
        setPage(old=>({runs:mergeLatest(page,old),total:page.total}));
        if (followLatest.current) selection.current = runs[0]?.run_id || "";
        if (selection.current) {
          const id = selection.current;
          if (!active.current && id === verified) return;
          const v = (await last.current("run-status", { run_id: id }, pollController.signal)) as RunRecord;
          if (mounted && seq === epoch.current && selection.current === id) {
            setRun(v);
            verified = id;
            if (liveStatuses.includes(v.status)) watched.current.add(id);
            else if (v.status === "succeeded" && watched.current.delete(id) && started.current !== id && !runs.some(r=>r.run_id===id && r.sim_batch_id)) {
              const took = spanOf(v);
              setDone({ id, revision: v.source_revision, points: v.output?.points ?? 0, took: took == null ? "" : clock(took) });
            }
            if (started.current === id && v.status === "succeeded") {
              started.current = "";
              open.current?.(id);
            }
            active.current = liveStatuses.includes(v.status);
          }
        }
      } catch (e) {
        if (mounted) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        reading = false;
      }
    }
    poll();
    const timer = setInterval(poll, 850);
    document.addEventListener("visibilitychange", poll);
    return () => {
      mounted = false;
      pollController.abort();
      earlier.current?.abort();earlier.current=null;
      action.current?.abort();
      epoch.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [model.project_id]);

  async function act(op: string, body: Record<string, unknown>) {
    setBusy(true);
    setErr("");
    action.current?.abort();
    const controller = action.current = new AbortController();
    const sequence = ++epoch.current;
    try {
      const v = await request(op, body, controller.signal);
      if (controller.signal.aborted || sequence !== epoch.current) return;
      if (op === "run-prepare" || op === "run-reprepare") {
        setExpiredId(null); setStaleMessage(""); setShowSettings(false);
        setReview(v as RunReview);
        setDrawer(null);
      } else {
        const rec = v as RunRecord;
        selection.current = rec.run_id;
        active.current = liveStatuses.includes(rec.status);
        if (active.current) watched.current.add(rec.run_id);
        setRun(rec);
        if (op === "run-start") {
          started.current = rec.run_id;
          followLatest.current = true;
          setReview(null);
        }
      }
      return v;
    } catch (e) {
      if (controller.signal.aborted || sequence !== epoch.current) return;
      const fault = e as HostError;
      const msg = fault?.code ? fault.code + " · " + (fault.detail ?? fault.message) : e instanceof Error ? e.message : String(e);
      if (
        op === "run-start" &&
        /^(INTENT_EXPIRED|INTENT_REPLACED|INVALID_INTENT|AUTHORIZATION_CHANGED|REVISION_CONFLICT|PROJECT_CHANGED)\b/.test(msg)
      ) {
        setExpiredId(String(body.run_id ?? ""));
        setStaleMessage(fault.detail ?? msg);
      } else {
        setErr(msg);
      }
      return undefined;
    } finally {
      if (action.current === controller) {
        action.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  function prepare(sourceId?: string, weather: Weather = "dry", parent?: {run_id:string;index:number;mode?:"continue"|"seed"}) {
    if (busy) return;
    if (configureUdm) return configureUdm();
    if (!validSeconds) {
      setDrawer(null);
      setShowSettings(true);
      requestAnimationFrame(() => timeoutInput.current?.focus());
      return;
    }
    setShowSettings(false);
    setDrawer(null);
    return act("run-prepare", {
      model_id: model.project_id,
      expected_revision: model.revision,
      expected_generation: generation,
      time_limit_sec: seconds,
      ...(parent && {parent_run_id:parent.run_id, parent_index:parent.index, ...(parent.mode === "seed" && {parent_mode:"seed"})}),
      ...(sourceId ? (weather === "dry" ? { steady_run_id: sourceId } : { dry_run_id: sourceId, weather }) : {}),
      engine,
    });
  }

  useImperativeHandle(controls, () => ({ prepare, batch(id) {
    setShowSettings(false);
    setDrawer(null);
    selectBatch(id);
  } }));

  function staleReason() {
    if (!review) return "";
    if (expiredId === review.run_id && staleMessage) return staleMessage;
    if (review.authorization_revision !== authorizationRevision) return "会话授权已改变，请重新预检。";
    if (review.active_compute_revision !== undefined && review.active_compute_revision !== computeRevision(model))
      return "工艺输入已改变，请重新预检。";
    if (!review.scenario && review.engine !== engine) return "计算引擎已改变，请重新预检。";
    // Moving nodes or marking zones leaves the computed input, and so this review, unchanged.
    if ((!review.scenario && (review.compute_revision ?? review.source_revision) !== computeRevision(model)) || review.generation !== generation)
      return "项目已更新，请重新预检当前修订。";
    if (!review.scenario && review.time_limit_sec !== seconds)
      return validSeconds
        ? `超时已从 ${review.time_limit_sec} 秒改为 ${seconds} 秒，请重新预检。`
        : "修正超时后可重新预检。";
    if (expiredId === review.run_id || Date.now() >= review.expires_at)
      return "确认单已超过 10 分钟有效期，请重新预检。";
    return "";
  }

  function toggleDrawer(target: "setup" | "history") {
    setDrawer((prev) => {
      const next = prev === target ? null : target;
      if (next) setShowSettings(false);
      return next;
    });
  }

  function toggleSettings() {
    setShowSettings((prev) => {
      const next = !prev;
      if (next) setDrawer(null);
      return next;
    });
  }

  const reviewedWeather = review?.input_summary.bsm1?.weather ?? "dry";
  const selectedWeather = weatherOf(run?.benchmark);
  const dryParent = run?.output?.can_start_wet ? run.run_id : run?.output?.dry_parent_id;
  const stale = staleReason();
  const hours = calcParams?.hours;

  const settingsVisible = showSettings || (!configureUdm && !validSeconds);
  const reviewVisible = !!(review && (!configureUdm || review.scenario) && drawer === null && !showSettings);
  const live = !!(run && liveStatuses.includes(run.status));
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 8000);
    return () => clearTimeout(timer);
  }, [done]);
  const startedAt = Date.parse(run?.created_at ?? "");
  const elapsed = live && Number.isFinite(startedAt) ? Math.max(0, now - startedAt) : null;
  const limitMs = (run?.time_limit_sec ?? 0) * 1000;
  const totalHours = Number(hours), perHour = Number(calcParams?.steps_per_hour);
  // Only abbreviate the toolbar readout. The settings input and preflight use the original value.
  const duration = hours != null && hours !== "" ? num(totalHours) : null;
  const engineName = "NumPy";
  const { save_points: points, saved_values: savedValues, limits } = capacity;
  const stepSeconds = perHour > 0 ? 3600 / perHour : 0;
  let gridIssue = "";
  if (totalHours > limits.hours) gridIssue = `计算时长超过 ${limits.hours} h 的上限`;
  else if (points === null) gridIssue = "时长与每小时步数的乘积须为正整数";
  else if (savedValues !== null && savedValues > limits.saved_values)
    gridIssue = `预计保存 ${savedValues.toLocaleString("zh-CN")} 个数值，超过 ${limits.saved_values.toLocaleString("zh-CN")} 的上限，请降低每小时步数或缩短时长`;
  const stepText = stepSeconds >= 60 ? +(stepSeconds / 60).toFixed(1) + " min" : numText(stepSeconds) + " s";
  function paramField(key: CalcParam) {
    if (!onSettingCommit) return null;
    if (key === "solver_method") return <div key={key} className={clsx(css.field, css.solverMethod)} data-dsh-control>积分方法
      <SegmentedControl id={solverId} label="计算参数 solver_method" value={String(calcParams[key])}
        onChange={v => onSettingCommit(key, v, model.revision)}
        options={[{ value: "scipy_solver", label: model.model_family === "bsm1_open_steady" ? "兼容 BDF" : "兼容设置" },
          { value: "bdf_sparse", label: "稀疏 BDF" },
          ...(model.model_family !== "bsm1_open_steady" ? [{ value: "lsoda", label: "LSODA" }] : [])]} />
    </div>;
    if (key === "max_step_h") return <label key={key} className={css.field}>内部最大步长 (h)
      <Cell label="计算参数 max_step_h" numeric value={calcParams[key] ?? ""} revision={model.revision}
        placeholder="自动" onCommit={(value: unknown, rev: number) => onSettingCommit(key, value, rev)} /></label>;
    const unit = calcParamUnits[key];
    return (
      <label key={key} className={css.field}>
        {calcParamLabels[key]}
        <span className={css.box} data-unit={unit || undefined}>
          <Cell
            label={"计算参数 " + key}
            revision={model.revision}
            value={calcParams[key]}
            numeric={true}
            onCommit={(value: unknown, rev: number) => onSettingCommit(key, value, rev)}
          />
          {unit && <u>{unit}</u>}
        </span>
      </label>
    );
  }
  function openSettings(focusTimeout = false) {
    setDrawer(null);
    setShowSettings(true);
    if (focusTimeout) requestAnimationFrame(() => timeoutInput.current?.select());
  }

  const issue = run?.error?.context ?? run?.output?.grid_accuracy?.first_discarded ?? run?.grid_accuracy?.first_discarded;
  const locateFailure = run?.model_id === model.project_id && (run.compute_revision ?? run.source_revision) === computeRevision(model) && issue?.kind && locateNode && model.editor.nodes?.some(n => n.id === issue.node_id)
    ? () => { setDrawer(null); locateNode(issue.node_id, issue.component); } : undefined;
  let notice: Notice | null = null;
  if (err) {
    const m = /^([A-Z][A-Z0-9_]{2,})(?:\s*·\s*|:\s*|\s+)?([\s\S]*)$/.exec(err);
    const code = m?.[1], message = (m && m[2]) || err;
    notice =
      code === "ENV_NOT_READY"
        ? {
            title: "无法预检",
            state: "计算环境未就绪",
            tone: "warn",
            why: message,
            code,
            actions: setupCtrl ? [["准备计算环境", () => (setErr(""), setDrawer("setup")), "primary"]] : [],
            close: () => setErr(""),
          }
        : code === "INVALID_INPUT"
          ? {
              title: "无法预检",
              state: "运行设置超出范围",
              tone: "warn",
              why: /^[a-z_ /]+$/.test(message)
                ? "检查这些设置是否在允许范围内：" +
                  message.replace(/[a-z_]+/g, (k) => (k in calcParamLabels ? calcParamLabels[k as CalcParam] : k))
                : message,
              code,
              actions: [["调整运行设置", () => (setErr(""), openSettings()), "outline"]],
              close: () => setErr(""),
            }
          : { title: "操作未完成", tone: "bad", why: message, code, actions: [], close: () => setErr("") };
    if (repairInput && (code === "MISSING_INITIAL" || code === "MISSING_COMPONENTS")) {
      const needsComponents = code === "MISSING_COMPONENTS";
      notice = { title: needsComponents ? "缺少项目组分" : "缺少节点初值", why: message, code, tone: "warn",
        actions: [[needsComponents ? "登记组分" : "填写初值", () => { setErr(""); repairInput(needsComponents ? "components" : "initial"); }, "primary"]],
        close: () => setErr(""),
      };
    }
  } else if (run && failedStatuses.includes(run.status) && watched.current.has(run.run_id) && dismissed !== run.run_id) {
    const took = spanOf(run);
    const dismiss = () => setDismissed(run.run_id);
    const timedOut = run.status === "timed_out";
    notice = {
      title: timedOut ? "超过运行上限" : run.status === "interrupted" ? "运行中断" : "运行失败",
      state: "修订 " + run.source_revision,
      tone: "bad",
      why: timedOut
        ? (took != null ? "运行了 " + clock(took) + "，" : "") + "达到 " + (run.time_limit_sec ?? "设定的") + " 秒上限后停止，没有保存结果。"
        : run.error?.message || "运行没有完成，没有保存结果。",
      code: timedOut ? undefined : run.error?.code,
      facts: [
        ["运行", run.run_id.slice(0, 8) + "…" + run.run_id.slice(-6)] as [string, string],
        ...(took != null ? [["用时", clock(took)] as [string, string]] : []),
        ...(run.engine ? [["引擎", run.engine === "numpy" ? "NumPy" : "Torch"] as [string, string]] : []),
      ],
      actions: [
        ...(locateFailure ? [["定位异常节点", () => { dismiss(); locateFailure(); }, "primary"] as Notice["actions"][number]] : []),
        ["查看运行记录", () => (dismiss(), setShowSettings(false), setDrawer("history")), "ghost"],
        ["调整运行设置", () => (dismiss(), openSettings(timedOut)), "outline"],
      ],
      close: dismiss,
    };
  }
  const isOpen = reviewVisible || settingsVisible || drawer !== null || !!notice || !!done;
  const familyLabel =
    model.model_family === "bsm1_open_steady" ? "BSM1 开环计算" : model.model_family === "udm"
      ? "本地 UDM 反应计算"
      : model.model_family === "asm1"
        ? "ASM1 闭路计算"
        : "本地物料衡算";

  return (
    <>
    <BatchGlow batches={[...batches,...completed]} enabled={glowOn && (!live || !!batch)}/>
    <RunGlow
      enabled={glowOn && !batch && !list.find(r=>r.run_id===run?.run_id)?.sim_batch_id}
      runId={run?.run_id}
      status={run?.status}
      progress={live ? (elapsed != null && limitMs > 0 ? elapsed / limitMs : 0) : null}
    />
    <div
      className={clsx("aw-runs", css.dock)}
      data-open={isOpen ? "true" : undefined}
      data-dialog={settingsVisible || reviewVisible ? "open" : undefined}
      data-inspector={hasInspector ? "open" : undefined}
      hidden={covered}
      aria-label={familyLabel}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !(e.target as HTMLElement).closest("input, textarea, select")
        ) {
          if (drawer) setDrawer(null);
          else if (showSettings && validSeconds) setShowSettings(false);
          else if (notice) notice.close();
          else if (done) setDone(null);
        }
      }}
    >
      {setupProps && <SetupBridge props={setupProps} onChange={setSetupCtrl} />}

      {reviewVisible && review && (
        <RunReviewCard
          key={review.run_id}
          review={review}
          request={request}
          extras={<SaveScenario request={request} run={review}/>}
          editor={model.editor as unknown as Graph}
          className={css.popover}
          closeButton={
            <button
              type="button"
              className={css.close}
              aria-label="关闭确认单"
              disabled={busy}
              onClick={() => setReview(null)}
            >
              <CloseIcon />
            </button>
          }
          notice={stale && (
            <p role="status" className="aw-stale-review">
              {stale}
            </p>
          )}
        >
          <Button
            data-dsh-control
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setReview(null)}
          >
            取消
          </Button>
          <Button
            data-dsh-control
            variant="primary"
            size="sm"
            disabled={busy || !validSeconds}
            onClick={() => {
              if (stale || Date.now() >= review.expires_at) {
                if (review.scenario) return act("run-prepare",{model_id:model.project_id,expected_revision:model.revision,
                  expected_generation:generation,scenario_id:review.scenario.id,base_scenario_id:review.comparison?.base_scenario_id});
                return prepare(review.input_summary.bsm1?.seed?.run_id, reviewedWeather, review.input_summary.continuation);
              }
              return act("run-start", {
                run_id: review.run_id,
                job_sha256: review.job_sha256,
              });
            }}
          >
            {stale ? "重新预检" : "确认运行"}
          </Button>
        </RunReviewCard>
      )}

      {settingsVisible && (
        <div className={clsx(glass.sheet, css.popover, css.settingsCard)} role="region" aria-label="运行设置面板">
          <div className={css.cardHead}>
            <strong>运行设置</strong>
            <span className={css.cardState}>
              {validSeconds ? (
                "修订 " + model.revision
              ) : (
                <>
                  <StateDot state="error" size={8} />
                  需修正
                </>
              )}
            </span>
            {validSeconds && (
              <button type="button" className={css.close} aria-label="收起设置" onClick={() => setShowSettings(false)}>
                <CloseIcon />
              </button>
            )}
          </div>
          <div className={css.popoverBody}>
            <RunScenarios request={request} disabled={busy} prepare={(id,base)=>void act("run-prepare",{model_id:model.project_id,
              expected_revision:model.revision,expected_generation:generation,scenario_id:id,base_scenario_id:base})}/>
            {boundVersions.length>0 && <details className={css.scenarios}><summary>本次运行的反应池绑定</summary>
              {Object.entries(model.udm_workspace?.bindings ?? {}).map(([id,b])=><Button key={id} size="sm" variant="ghost"
                onClick={()=>{setShowSettings(false);inspectBinding?.(id);}}>
                {id} · {model.udm_workspace?.versions?.find(v=>v.model_id===b.model_id && v.version===b.version)?.definition.name} v{b.version}
              </Button>)}</details>}
            <div className={css.group}>计算引擎 · NumPy / SciPy CPU</div>
            {!reviewVisible && calcParams && onSettingCommit && (
              <>
                {(["hours", "steps_per_hour"] as const).some((k) => Object.hasOwn(calcParams, k)) && (
                  <>
                    <div className={css.group}>时间</div>
                    <div className={css.fields}>{(["hours", "steps_per_hour"] as const).map(paramField)}</div>
                    <p className={css.derived} data-invalid={gridIssue ? true : undefined} role={gridIssue ? "alert" : undefined}>
                      {points !== null && <>共 <b>{points.toLocaleString("zh-CN")}</b> 个保存点，步长 <b>{stepText}</b>{gridIssue && "，"}</>}
                      {gridIssue}
                    </p>
                  </>
                )}
                {(["solver_method", "tolerance"] as const).some((k) => Object.hasOwn(calcParams, k)) && (
                  <>
                    <div className={css.group}>求解器</div>
                    <div className={css.fields}>{(["solver_method", "tolerance", "max_step_h"] as const).map(paramField)}</div>
                  </>
                )}
              </>
            )}
            <div className={css.group}>运行上限</div>
            <div className={css.fields}>
              <label className={css.field} data-invalid={!validSeconds || undefined}>
                超时
                <span className={css.box}>
                  <input
                    ref={timeoutInput}
                    aria-label="运行超时秒"
                    type="number"
                    min="1"
                    max="600"
                    step="1"
                    inputMode="numeric"
                    value={timeoutText}
                    onChange={(e) => setTimeoutText(e.target.value)}
                    aria-invalid={!validSeconds || undefined}
                    aria-describedby={!validSeconds ? timeoutHint : undefined}
                  />
                  <u>秒</u>
                </span>
                {!validSeconds && (
                  <small id={timeoutHint} className={css.fieldError} role="alert">
                    填 1–600 的整数
                  </small>
                )}
              </label>
            </div>
            <div className={css.toggleRow} data-dsh-control>
              <span aria-hidden="true">运行氛围灯</span>
              <Switch checked={glowOn} onChange={setGlowOn} label="运行氛围灯" />
            </div>
          </div>
          {!reviewVisible && calcParams && onSettingCommit && (
            <p className={css.cardFoot}>时间与求解器改动保存为新修订，需重新预检</p>
          )}
        </div>
      )}

      {drawer === "setup" && setupCtrl && (
        <div className={clsx("aw-setup", glass.sheet, css.popover)} role="region" aria-label="计算环境">
          <div className={css.cardHead}>
            <strong>计算环境</strong>
            <span className={css.cardState}>
              <StateDot state={setupCtrl.dot} size={8} />
              {setupCtrl.label}
            </span>
            <button
              type="button"
              className={css.close}
              aria-label="收起环境面板"
              onClick={() => setDrawer(null)}
            >
              <CloseIcon />
            </button>
          </div>
          <div className={css.popoverBody}>
            <SetupDrawerBody setup={setupCtrl} />
          </div>
        </div>
      )}

      {drawer === "history" && (
        <div className={clsx(glass.sheet, css.popover)} role="region" aria-label="运行记录面板">
          <div className={css.cardHead}>
            <strong>运行记录</strong>
            {list.length > 0 && <span className={css.cardState}>{total} 次</span>}
            <button
              type="button"
              className={css.close}
              aria-label="收起记录面板"
              onClick={() => setDrawer(null)}
            >
              <CloseIcon />
            </button>
          </div>
          <ul className={clsx(css.popoverBody, css.runs)}>
            {(list.length ? list : run ? [{ run_id: run.run_id, status: run.status, revision: run.source_revision, created_at: "", benchmark: run.benchmark }] : []).map((r) => {
              const current = r.run_id === run?.run_id;
              const weather = weatherOf(r.benchmark);
              return (
                <li key={r.run_id} aria-current={current || undefined}>
                  <button
                    type="button"
                    className={css.runRow}
                    aria-expanded={current}
                    disabled={busy}
                    onClick={() => {
                      if (current) return;
                      selection.current = r.run_id;
                      followLatest.current = r.run_id === list[0]?.run_id;
                      void act("run-status", { run_id: r.run_id });
                    }}
                  >
                    <StateDot state={runStateDot(r.status)} size={8} />
                    <span className={css.runTitle}>
                      <strong>
                        {labels[r.status] ?? r.status} · 修订 {r.revision}
                      </strong>
                      {r.case_id && <small>批次 {r.sim_batch_id?.slice(0,8)} · {r.case_id}</small>}
                      {weather && <small>{weatherNames[weather]}</small>}
                      {r.scenario && <small>{r.scenario.name}</small>}
                      {current && run?.output && run.status === "succeeded" && <small>{run.output.points} 个保存点</small>}
                    </span>
                    {r.created_at && <time dateTime={r.created_at}>{shortTime(r.created_at)}</time>}
                  </button>
                  {current && run && (
                    <div data-testid="run-record" data-run={run.run_id} data-status={run.status} className={css.runDetail}>
                      {run.scenario && <p>命名工况 · {run.scenario.name}</p>}
                      {run.continuation && <div>起点 · <ContinuationPoint point={run.continuation} /></div>}
                      {run.job_sha256 && <SaveScenario key={run.run_id} request={request} run={run}/>}
                      {run.output?.weather_reference_error && <p role="alert">逐组分核验未完成 · {run.output.weather_reference_error}</p>}
                      <SolverLog run={run}/>
                      {run.error && (
                        <p role="alert" className={css.runError}>
                          {run.error.code} · {run.error.context?.kind ? stateIssue(run.error.context) : run.error.message}
                        </p>
                      )}
                      <div className={css.runActions}>
                        {locateFailure && <Button size="sm" onClick={locateFailure}>定位异常节点</Button>}
                        {run.output && run.status === "succeeded" && (
                          <Button data-dsh-control variant="primary" size="sm" onClick={() => open.current?.(run.run_id)}>
                            在结果中查看
                          </Button>
                        )}
                        {run.output && run.status === "succeeded" && model.model_family !== "bsm1_open_steady" && <>
                          <ContinuationCheck key={run.run_id} model={model} generation={generation} request={request}
                            runId={run.run_id} points={run.output.points} busy={busy}
                            prepare={parent=>void prepare(undefined,"dry",parent)}/>
                        </>}
                        {run.output?.can_start_dry && (
                          <Button data-dsh-control variant="outline" size="sm" disabled={busy} onClick={() => prepare(run.run_id)}>
                            预检旱天 14 天
                          </Button>
                        )}
                        {dryParent &&
                          (["rain", "storm"] as const)
                            .filter((w) => w !== selectedWeather)
                            .map((w) => (
                              <Button key={w} data-dsh-control variant="outline" size="sm" disabled={busy} onClick={() => prepare(dryParent, w)}>
                                {run.output?.dry_parent_id ? "同一旱天末点 · " : ""}预检{weatherNames[w]} 14 天
                              </Button>
                            ))}
                        {live && !r.sim_batch_id && (
                          <Button
                            data-dsh-control
                            data-danger
                            variant="outline"
                            size="sm"
                            disabled={busy || run.status === "stopping"}
                            onClick={() => void act("run-stop", { run_id: run.run_id })}
                          >
                            {run.status === "stopping" ? "正在停止…" : "停止运行"}
                          </Button>
                        )}
                        <span className={css.spacer} />
                        <Button
                          data-dsh-control
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            setChecked(null);
                            const result = (await act("run-status", { run_id: run.run_id })) as RunRecord | undefined;
                            if (result) setChecked({ id: result.run_id, status: result.status, time: new Date().toLocaleTimeString() });
                          }}
                        >
                          核验状态
                        </Button>
                      </div>
                      {checked?.id === run.run_id && checked.status === run.status && (
                        <small className={css.checked} role="status">
                          状态已核验 · {checked.time}
                        </small>
                      )}
                      <dl className={css.ids}>
                        <dt>运行</dt>
                        <dd>
                          <CopyText text={run.run_id} label="运行 ID" />
                        </dd>
                        {run.dsh_job_id && (
                          <>
                            <dt>后台任务</dt>
                            <dd>
                              <CopyText text={run.dsh_job_id} label="后台任务 ID" />
                            </dd>
                          </>
                        )}
                        {run.output?.object_key && (
                          <>
                            <dt>结果文件</dt>
                            <dd>
                              <CopyText text={run.output.object_key} label="结果文件路径" />
                            </dd>
                          </>
                        )}
                      </dl>
                    </div>
                  )}
                </li>
              );
            })}
            {list.length<total && <li><Button size="sm" disabled={paging} onClick={()=>void loadEarlier()}>
              {paging?"正在加载…":"加载更早记录"} · {list.length} / {total}
            </Button></li>}
          </ul>
        </div>
      )}

      {notice && !reviewVisible && !settingsVisible && drawer === null && (
        <section className={clsx(glass.sheet, css.popover, css.notice)} role="alert" aria-label={notice.title}>
          <div className={css.cardHead}>
            <strong>{notice.title}</strong>
            <span className={css.noticeState} data-tone={notice.tone}>
              {notice.state}
            </span>
            <button type="button" className={css.close} aria-label={"关闭" + notice.title} onClick={notice.close}>
              <CloseIcon />
            </button>
          </div>
          <div className={css.popoverBody}>
            <p className={css.why}>{notice.why}</p>
            {notice.code && <code className={css.code}>{notice.code}</code>}
            {notice.facts && (
              <dl className={css.noticeFacts}>
                {notice.facts.map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </React.Fragment>
                ))}
              </dl>
            )}
          </div>
          {notice.actions.length > 0 && (
            <div className={css.noticeActions}>
              {notice.actions.map(([label, run, variant]) => (
                <Button key={label} data-dsh-control variant={variant} size="sm" onClick={run}>
                  {label}
                </Button>
              ))}
            </div>
          )}
        </section>
      )}

      {done && !notice && !reviewVisible && !settingsVisible && drawer === null && (
        <div className={clsx(glass.sheet, css.toast)} role="status">
          <span className={css.donePill}>已完成</span>
          <span className={css.toastText}>
            修订 {done.revision} · {done.points} 个保存点{done.took ? " · " + done.took : ""}
          </span>
          <button type="button" className={css.close} aria-label="关闭提示" onClick={() => setDone(null)}>
            <CloseIcon />
          </button>
        </div>
      )}

      {!reviewVisible && !settingsVisible && <BatchProgress key={batchId} id={batchId} select={selectBatch} request={request} generation={generation}
        active={batches} completed={completed} history={drawer==="history"}
        dismiss={id=>setCompleted(old=>old.filter(b=>b.sim_batch_id!==id))} onResult={onResult}/>}
      <div ref={plate} className={clsx(glass.capsule, css.plate)} data-aw-fit="bottom">
        {setupCtrl && (
          <Tooltip portal label={"计算环境 · " + setupCtrl.label} side="top">
            <button
              type="button"
              className={clsx(
                css.chip,
                (setupCtrl.status?.phase === "error" || setupCtrl.err) && css.chipError,
              )}
              aria-label={"计算环境 · " + setupCtrl.label}
              aria-expanded={drawer === "setup"}
              onClick={() => toggleDrawer("setup")}
            >
              <StateDot state={setupCtrl.dot} size={10} />
              <span>{setupCtrl.shortLabel}</span>
            </button>
          </Tooltip>
        )}
        {setupCtrl && <span className={css.divider} aria-hidden="true" />}
        {configureUdm ? (
          <>
            <span className={css.udmNote}>请先绑定反应模型</span>
            <Button data-dsh-control size="sm" variant="ghost" onClick={toggleSettings}>命名工况</Button>
            <Button data-dsh-control variant="primary" size="sm" onClick={configureUdm}>
              核对 UDM 配置
            </Button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={clsx(css.chip, !validSeconds && css.chipError)}
              aria-label="运行设置"
              title={duration ? `${hours} h · ${engineName}` : engineName}
              aria-expanded={settingsVisible}
              onClick={toggleSettings}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" className={css.icon}>
                <path d="M2 4h12M2 8h12M2 12h12" />
                <circle cx="5" cy="4" r="1.5" fill="currentColor" />
                <circle cx="11" cy="8" r="1.5" fill="currentColor" />
                <circle cx="7" cy="12" r="1.5" fill="currentColor" />
              </svg>
              <span>
                {duration && <>{duration.full && "≈"}{duration.text} h</>}
                <span className={duration ? css.long : undefined}>{duration && " · "}{engineName}</span>
              </span>
            </button>
            {batch ? null : live && run ? (
              <Button
                data-dsh-control
                data-danger
                variant="outline"
                size="sm"
                aria-label={run.status === "stopping" ? "正在停止" : "停止运行"}
                disabled={busy || run.status === "stopping"}
                onClick={() => void act("run-stop", { run_id: run.run_id })}
              >
                {run.status === "stopping" ? "正在停止…" : "停止"}
              </Button>
            ) : (
              <Button
                data-dsh-control
                variant="primary"
                size="sm"
                disabled={busy || !validSeconds}
                onClick={() => prepare()}
                aria-label="预检运行"
              >
                <span>
                  预检运行
                  {boundVersions.length > 0 && (
                    <span className={boundVersions.length > 1 ? css.long : undefined}>
                      {" · "}{boundVersions.length <= 3 ? boundVersions.join("/") : boundVersions.length + " 个版本"}
                    </span>
                  )}
                </span>
              </Button>
            )}
          </>
        )}
        {(run || list.length > 0) && (
          <div className={css.results}>
            {run && run.output && run.status === "succeeded" && drawer !== "history" && (
              <Button
                data-dsh-control
                variant="outline"
                size="sm"
                className={css.glassOutline}
                aria-label={"查看" + words.effluent + "曲线"}
                onClick={() => open.current?.(run.run_id)}
              >
                <span>查看<span className={css.long}>{words.effluent}</span>曲线</span>
              </Button>
            )}
            <button
              type="button"
              className={clsx(
                css.chip,
                live && css.liveChip,
                run && ["failed", "timed_out", "interrupted"].includes(run.status) && css.chipError,
              )}
              aria-label="运行记录"
              aria-expanded={drawer === "history"}
              onClick={() => toggleDrawer("history")}
            >
              <StateDot state={runStateDot(run?.status)} size={10} />
              {live && run ? (
                <>
                  <span>{labels[run.status] ?? run.status}</span>
                  {elapsed != null && <span className={css.clock}>{clock(elapsed)}</span>}
                  {elapsed != null && limitMs > 0 && (
                    <span className={css.gauge} aria-hidden="true">
                      <i style={{ width: Math.min(100, (elapsed / limitMs) * 100) + "%" }} />
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span>
                    {run ? (
                      <>
                        {labels[run.status] ?? run.status} · 修订 {run.source_revision}
                        {model.revision !== run.source_revision && <span className={css.ahead} title={"模型当前为修订 " + model.revision}> → {model.revision}</span>}
                      </>
                    ) : (
                      "运行记录"
                    )}
                  </span>
                  {list.length > 1 && <small className={clsx(css.count, css.long)}>共 {total} 次</small>}
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
