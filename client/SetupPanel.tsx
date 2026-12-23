import React, { useEffect, useRef, useState } from "react";
import { Button, type StateDotState } from "@deepseek-ai/dsh-client-ui-primitives";
import CopyText from "./CopyText";
import css from "./SetupPanel.module.css";

export interface SetupStatus {
  phase: "idle" | "verifying" | "extracting" | "checking" | "ready" | "error";
  installed: boolean;
  external: boolean;
  bundled: boolean;
  online: boolean;
  busy: boolean;
  error: string | null;
  explanation: string | null;
  check?: {
    stage: "integrity" | "numpy" | "worker";
    reason: string;
    elapsed_ms: number;
    limit_ms?: number;
    exit_code?: number;
    exception?: string;
    winerror?: number;
    system_code?: string;
  } | null;
  bytes: number;
  expanded_bytes: number;
  percent: number;
  location: string;
  build: string;
  platform: string;
  arch: string;
  engines: string[];
  sha256: string;
}

export interface SetupProps {
  request(op: string, body: Record<string, never>, signal?: AbortSignal): Promise<SetupStatus>;
  visible?(): boolean;
  upload(file: File): Promise<SetupStatus>;
  workspaceDirectory: string;
}

export interface SetupController {
  status: SetupStatus | null;
  file: File | null;
  setFile: (file: File | null) => void;
  err: string;
  busy: boolean;
  label: string;
  shortLabel: string;
  dot: StateDotState;
  prepare: () => Promise<void>;
  exportDiagnostics: () => void;
  workspaceDirectory: string;
}

export function useSetup({ request, upload, workspaceDirectory, visible }: SetupProps): SetupController {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const isVisible = useRef(visible);
  isVisible.current = visible;
  const latest = useRef(request);
  latest.current = request;

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const seq = sequence.current;
      const hidden = document.hidden || isVisible.current?.() === false;
      try {
        if (!hidden) {
          const v = await latest.current("setup-status", {}, controller.signal);
          if (!controller.signal.aborted && seq === sequence.current) setStatus(v);
        }
      } catch (e) {
        if (!controller.signal.aborted && seq === sequence.current) setErr(e instanceof Error ? e.message : String(e));
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, hidden ? 5000 : 1500);
    }
    void refresh();
    return () => {
      controller.abort();
      sequence.current++;
      clearTimeout(timer);
    };
  }, []);

  async function prepare() {
    const seq = ++sequence.current;
    setBusy(true);
    setErr("");
    try {
      const v = file ? await upload(file) : await request("setup-start", {});
      if (seq !== sequence.current) return;
      setStatus(v);
      setFile(null);
    } catch (e) {
      if (seq === sequence.current) setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === sequence.current) {
        sequence.current++;
        setBusy(false);
      }
    }
  }

  function exportDiagnostics() {
    if (!status) return;
    const { build, platform, arch, phase, error, sha256, installed, percent, check } = status;
    const diagnostic = { build, platform, arch, phase, error, sha256, installed, percent,
      ...(check && { check: { stage: check.stage, reason: check.reason, elapsed_ms: check.elapsed_ms,
        limit_ms: check.limit_ms, exit_code: check.exit_code, exception: check.exception,
        winerror: check.winerror, system_code: check.system_code } }) };
    const url = URL.createObjectURL(
      new Blob(
        [JSON.stringify(diagnostic, null, 2)],
        { type: "application/json" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "aw-diagnostics.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  let label = err ? "检查失败" : "检查中";
  let shortLabel: string | undefined;
  let dot: StateDotState = err ? "error" : "ongoing";
  if (status) {
    const labels: Record<SetupStatus["phase"], string> = {
      idle: status.installed
        ? "已安装，可自检"
        : status.external
          ? "检测到已有环境，可自检"
          : "待准备",
      verifying: "正在核对安装包",
      extracting: "正在解包",
      checking: status.engines?.includes("worker") === false ? "正在验证 NumPy/SciPy" : "正在运行最小物料衡算",
      ready: "已就绪",
      error: "准备失败",
    };
    label = labels[status.phase];
    // Keep the full phase in the drawer, tooltip and accessible name.
    if (status.phase === "idle" && (status.installed || status.external)) shortLabel = "可自检";
    if (status.phase === "verifying") shortLabel = "核对中";
    if (status.phase === "extracting") shortLabel = "解包中";
    if (status.phase === "checking") shortLabel = "自检中";
    dot =
      status.phase === "ready"
        ? "done"
        : status.phase === "error"
          ? "error"
          : status.phase === "idle"
            ? status.installed || status.external
              ? "idle"
              : "warning"
            : "ongoing";
  }

  return {
    status,
    file,
    setFile,
    err,
    busy,
    label,
    shortLabel: shortLabel ?? label,
    dot,
    prepare,
    exportDiagnostics,
    workspaceDirectory,
  };
}

const steps: { phase: SetupStatus["phase"]; label: string }[] = [
  { phase: "verifying", label: "核对安装包" },
  { phase: "extracting", label: "解包" },
  { phase: "checking", label: "自检" },
];

/** The compute environment card above the run bar: where it lives, its progress and what to do next. */
export function SetupDrawerBody({ setup }: { setup: SetupController }) {
  const { status: s, file, setFile, err, busy, prepare, exportDiagnostics, workspaceDirectory } = setup;
  const fileInput = useRef<HTMLInputElement>(null);
  if (!s) return <p role="status" className={css.note}>{err || "正在检查本地计算组件…"}</p>;
  const mb = (n: number) => (n / 1048576).toFixed(0);
  const note =
    s.explanation ||
    (s.external && !s.installed
      ? "将优先核验现有求解器。"
      : s.bundled
        ? "安装包已附离线计算组件。"
        : s.online
          ? "将下载发布清单固定的计算组件。"
          : "");
  const canPrepare = !busy && !s.busy && !!(file || s.external || s.installed || s.bundled || s.online);
  const at = steps.findIndex((x) => x.phase === s.phase);
  return (
    <div className={css.body}>
      <dl className={css.facts}>
        <dt>平台</dt>
        <dd>{s.platform === "darwin" && s.arch === "arm64" ? "Apple Silicon Mac" :
          (s.platform === "win32" ? "Windows" : s.platform) + " " + s.arch}</dd>
        {s.bytes > 0 && <><dt>计算组件</dt>
        <dd>
          离线包 {mb(s.bytes)} MiB · 解包约 {mb(s.expanded_bytes)} MiB
        </dd></>}
        {workspaceDirectory && (
          <>
            <dt>工作区</dt>
            <dd>
              <CopyText text={workspaceDirectory} label="工作区路径" />
            </dd>
          </>
        )}
        <dt>安装位置</dt>
        <dd>
          <CopyText text={s.location} label="计算组件路径" />
        </dd>
      </dl>
      {note && <p className={css.note}>{note}</p>}
      {s.busy && (
        <div className={css.progress}>
          <ol className={css.steps}>
            {steps.map((x, i) => (
              <li key={x.phase} data-state={i < at ? "done" : i === at ? "now" : undefined}>
                {x.label}
                {i === at && " " + Math.round(s.percent) + "%"}
              </li>
            ))}
          </ol>
          <progress aria-label="计算环境准备进度" value={s.percent} max="100" />
        </div>
      )}
      {(s.error || err) && (
        <p role="alert" className={css.error}>
          {s.error} {err}
        </p>
      )}
      <div className={css.actions}>
        {s.phase === "ready" && !file ? (
          <span className={css.note}>{s.engines?.includes("worker") === false ? "NumPy/SciPy 自检已通过" : "最小物料衡算已通过"}</span>
        ) : (
          <Button data-dsh-control variant="primary" size="sm" disabled={!canPrepare} onClick={prepare}>
            {file ? "确认导入计算包" : s.phase === "error" ? "重试准备" : s.busy ? "准备中…" : "准备计算环境"}
          </Button>
        )}
        <input
          ref={fileInput}
          className={css.srOnly}
          aria-label="离线计算包"
          type="file"
          accept=".zip"
          disabled={busy || s.busy}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        {file ? (
          <span className={css.file} title={file.name}>
            <span>{file.name}</span>
            <button type="button" aria-label="取消所选计算包" onClick={() => setFile(null)}>
              ×
            </button>
          </span>
        ) : (
          s.phase !== "ready" && (
            <Button data-dsh-control variant="outline" size="sm" disabled={busy || s.busy} onClick={() => fileInput.current?.click()}>
              选择离线计算包…
            </Button>
          )
        )}
        <span className={css.spacer} />
        <Button data-dsh-control variant="ghost" size="sm" onClick={exportDiagnostics}>
          导出脱敏诊断
        </Button>
      </div>
    </div>
  );
}
