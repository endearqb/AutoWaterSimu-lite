import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Fault } from "../shared/fault.js";

const pinned = JSON.parse(
  fs.readFileSync(new URL("../shared/compute-manifest.json", import.meta.url)),
);
export function launchWorker(ctx, projects, args, signal, runtime = projects.runtime?.() ?? {python: process.env.AW_PYTHON}) {
  const { python } = runtime;
  if (!python || !path.isAbsolute(python) || !fs.existsSync(python)) {
    throw new Fault(
      "ENV_NOT_READY",
      503,
      "在模型页点击「准备计算环境」，或导入 Lite 计算包",
    );
  }
  const nonce = JSON.parse(
    fs.readFileSync(path.join(projects.root, ".aw-writer.lock")),
  ).nonce;
  return ctx.subprocess.spawn({
    argv: [
      python,
      fileURLToPath(new URL("./worker_entry.py", import.meta.url)),
      projects.root,
      nonce,
      ...args,
    ],
    cwd: projects.root,
    stdio: {
      stdin: "pipe",
      stdout: { maxBytes: 1048576 },
      stderr: { maxBytes: 65536 },
    },
    signal,
    graceMs: 500,
    env: {
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONNOUSERSITE: "1",
      PYTHONUTF8: "1",
      PYTHONPATH: fileURLToPath(new URL("../core/", import.meta.url)),
    },
  });
}
async function readCheckReport(proc, signal) {
  // The check runs entirely in the direct Python process. DSH seals collected
  // output on done; its Windows Job runner can fail later during teardown.
  const { exitCode } = await proc.done;
  signal?.throwIfAborted();
  if (exitCode !== 0) {
    const stderr = proc.collected.stderr?.readFrom(0).text ?? "";
    // Keep only a Python exception type and a numeric Windows error. A traceback
    // can contain the workspace path, account name and model inputs.
    const exception = [...stderr.matchAll(/^(ImportError|ModuleNotFoundError|PermissionError|FileNotFoundError|OSError|RuntimeError):/gm)].at(-1)?.[1];
    const winerror = stderr.match(/\[WinError (\d{1,5})\]/)?.[1];
    throw new Fault("ENV_NOT_READY", 503, "计算自检进程异常退出", { reason: "process_exit", exit_code: exitCode,
      ...(exception && { exception }), ...(winerror && { winerror: Number(winerror) }) });
  }
  const output = proc.collected.stdout.readFrom(0);
  if (!output.lossy) {
    try {
      const report = JSON.parse(output.text);
      if (report && typeof report === "object" && !Array.isArray(report)) return report;
    } catch { /* Return the same failure for missing, truncated and malformed reports. */ }
  }
  throw new Fault("ENV_NOT_READY", 503, "计算自检回执不完整", { reason: "invalid_report" });
}

export async function numpyCheck(ctx, projects, signal, inputFile, runtime = projects.runtime?.()) {
  const proc = launchWorker(ctx, projects, ["--numpy", "--self-check", ...(inputFile ? ["--check-input",inputFile] : [])], signal, runtime);
  const report = await readCheckReport(proc, signal);
  if (report.input_error) throw new Fault("INVALID_INPUT",422,report.input_error);
  const manifest = runtime?.manifest ?? pinned;
  if (typeof report.worker_version !== "string" || !report.worker_version ||
      report.engine !== "numpy" || report.numpy !== manifest.dependencies.numpy ||
      report.scipy !== manifest.dependencies.scipy ||
      (runtime?.directory && report.python !== manifest.python))
    throw new Fault("ENV_NOT_READY", 503, "Python 或 NumPy/SciPy 版本与计算清单不符", { reason: "report_mismatch" });
  return report.worker_version;
}
