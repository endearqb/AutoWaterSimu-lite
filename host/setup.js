import {requireOwner, requirePeer} from "./admission.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import zipReader from "../lib/zip-reader.cjs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Fault, writeJson } from "./projects.js";
import { numpyCheck } from "./worker.js";
import mac from "../shared/compute-manifest.json" with { type: "json" };
import windows from "../shared/compute-manifest-windows-x64.json" with { type: "json" };
import { BUILD } from "../shared/version.js";
import { logUnexpected } from "./log.js";
const packages = [
  { ...mac, executable: "python/bin/python3.11" },
  { ...windows, executable: "python/python.exe" },
];
const packageFor = (platform, arch) => packages.find(p => p.platform === platform && p.arch === arch);
const here = fileURLToPath(new URL("../compute/", import.meta.url));
const advice = {
  WRONG_PLATFORM: "离线计算包支持 Apple Silicon Mac 和 Windows x64。仍可编辑项目或查看历史。",
  NOT_ENOUGH_SPACE: "空间不足，释放空间后重试。",
  PACKAGE_MISSING: "请选择此版本的 Lite 计算包，或联网后重试。",
  PACKAGE_INVALID: "计算包与此版本不符；请重新选择原始 ZIP。",
  CHECK_FAILED: "计算环境自检未通过。可以重试，或选择离线 ZIP 修复。",
  RUN_ACTIVE: "当前正在计算，请等运行结束后再准备。",
  SETUP_FAILED: "准备中断；可以重试，项目数据已保留。",
};
const fault = (code) => new Fault(code, 422, advice[code]);
const retainMs = 60 * 60 * 1000;
const checkStages = { numpy: "NumPy/SciPy 自检" };
const checkReasons = {
  integrity: "未通过", launch_failed: "启动失败", process_exit: "进程异常退出",
  invalid_report: "回执不完整", report_mismatch: "结果与计算清单不符", cancelled: "已中止",
};
const checkSystemCodes = new Set(["ENOENT", "EACCES", "EPERM", "EFTYPE", "EBUSY",
  "SUBPROCESS_RUNNER_FAILED", "SUBPROCESS_RUNNER_IPC_FAILED"]);
function checkExplanation(check) {
  const detail = check.reason === "timeout" ? "超过 " + check.limit_ms / 60000 + " 分钟" : checkReasons[check.reason];
  return checkStages[check.stage] + detail + "。请点击「重试准备」，若再次失败，请导出脱敏诊断。";
}
// Only called after matching the complete archive to the selected package digest.
async function unpack(archive, dir, manifest, signal) {
  const zip = await zipReader.openPromise(archive, { autoClose: false, strictFileNames: true });
  try {
    if (zip.entryCount !== manifest.files) throw fault("PACKAGE_INVALID");
    let expanded = 0;
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      const name = entry.fileName;
      const mode = entry.externalFileAttributes >>> 16;
      expanded += entry.uncompressedSize;
      if ((mode & 0o170000) !== 0o100000 || /[\\:]/.test(name) ||
          name.split("/").some(part => !part || part === "." || part === "..") ||
          expanded > manifest.expanded_bytes) throw fault("PACKAGE_INVALID");
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      await pipeline(await zip.openReadStreamPromise(entry),
        fs.createWriteStream(file, { flags: "wx", mode: mode & 0o111 ? 0o755 : 0o644 }), { signal });
    }
    if (expanded !== manifest.expanded_bytes) throw fault("PACKAGE_INVALID");
  } finally {
    const closed = once(zip, "close");
    zip.close();
    await closed;
  }
}
// GitHub Releases redirects the versioned URL to a signed asset URL.
async function releaseAsset(url, signal) {
  let location = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (location.protocol !== "https:" || location.username || location.password ||
        !(location.hostname === "github.com" || location.hostname.endsWith(".githubusercontent.com")))
      throw fault("SETUP_FAILED");
    const response = await fetch(location, { redirect: "manual", signal });
    if (response.ok && response.body) return response;
    await response.body?.cancel();
    const next = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !next) break;
    location = new URL(next, location);
  }
  throw fault("SETUP_FAILED");
}

export function checkSpace(free, manifest = mac) {
  if (free < manifest.bytes + manifest.expanded_bytes + 192 * 1024 * 1024)
    throw fault("NOT_ENOUGH_SPACE");
}
export function checkPlatform(platform, arch) {
  if (!packageFor(platform, arch))
    throw fault("WRONG_PLATFORM");
}
export class Setup {
  // system lets tests exercise package checks on hosts other than the manifest platform.
  constructor(ctx, projects, runs, base, system = process) {
    Object.assign(this, { ctx, projects, runs, base });
    this.system = { platform: system.platform, arch: system.arch };
    const manifest = packageFor(system.platform, system.arch);
    this.manifest = manifest;
    this.engines = ["numpy"];
    this.pointer = manifest && path.join(base, manifest.sha256 + ".json");
    this.bundled = manifest && path.join(here, manifest.filename);
    this.online = /^https:\/\//.test(manifest?.url ?? "") ? manifest.url : null;
    this.abort = new AbortController();
    this.phase = "idle";
    this.percent = 0;
  }
  paths(dir) {
    return {
      python: path.join(dir, this.manifest.executable),
      manifest: this.manifest,
      directory: dir,
    };
  }
  activeDir() {
    const manifest = this.manifest;
    if (!manifest) return null;
    try {
      const name = JSON.parse(fs.readFileSync(this.pointer)).directory;
      if (
        typeof name !== "string" ||
        !name.startsWith(manifest.sha256 + "-") ||
        !/^[a-f0-9-]+$/.test(name)
      )
        return null;
      const dir = path.join(this.base, name);
      return fs.readFileSync(path.join(dir, ".checked"), "utf8") ===
        manifest.sha256
        ? dir
        : null;
    } catch {
      return null;
    }
  }
  installed() {
    return !!this.activeDir();
  }
  external() {
    return process.env.AW_PYTHON;
  }
  runtime() {
    const current = this.activeDir();
    return current ? this.paths(current) : { python: process.env.AW_PYTHON, manifest: this.manifest };
  }
  status() {
    const manifest = this.manifest;
    return {
      phase: this.phase,
      busy: !!this.work,
      percent: this.percent,
      error: this.error ?? null,
      explanation: this.error === "CHECK_FAILED" && this.checkFailure
        ? checkExplanation(this.checkFailure) : advice[this.error] ?? (!manifest && !this.external() ? advice.WRONG_PLATFORM : null),
      check: this.checkFailure ?? null,
      installed: this.installed(),
      external: !!this.external(),
      bundled: !!this.bundled && fs.existsSync(this.bundled),
      online: !!this.online,
      bytes: manifest?.bytes ?? 0,
      expanded_bytes: manifest?.expanded_bytes ?? 0,
      sha256: manifest?.sha256 ?? "",
      filename: manifest?.filename ?? "",
      engines: this.engines,
      platform: this.system.platform,
      arch: this.system.arch,
      build: BUILD,
      location: this.base,
      projects: this.projects.root,
    };
  }
  reason() {
    const manifest = this.manifest;
    if (!manifest || this.external() && !this.installed() && !this.forcePack) return "核验现有计算环境并运行最小任务";
    return (
      "准备本地计算环境（校验及运行最小任务）：" +
      manifest.filename +
      " · " +
      Math.ceil(manifest.bytes / 1048576) +
      " MiB · SHA-256 " +
      manifest.sha256 +
      " · " +
      this.base
    );
  }
  start(input) {
    if (this.abort.signal.aborted) throw new Fault("HOST_STOPPING",503);
    if (this.work) {
      input?.resume();
      return this.status();
    }
    if (this.runs.active) throw fault("RUN_ACTIVE");
    this.error = null;
    this.checkFailure = null;
    this.percent = 0;
    this.phase = "checking";
    this.work = this.install(input)
      .then(() => {
        this.phase = "ready";
        this.percent = 100;
      })
      .catch((e) => {
        this.phase = "error";
        this.error = advice[e.code]
          ? e.code
          : e.code === "ENOSPC"
            ? "NOT_ENOUGH_SPACE"
            : "SETUP_FAILED";
        if (this.error === "SETUP_FAILED") logUnexpected(this.ctx, "setup", e);
      })
      .finally(() => {
        this.work = null;
      });
    return this.status();
  }
  async check(runtime) {
    this.phase = "checking";
    const started = performance.now();
    const limit = this.system.platform === "win32" ? 300000 : 120000;
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(limit)]);
    try {
      signal.throwIfAborted();
      return await numpyCheck(this.ctx, this.projects, signal, undefined, runtime);
    } catch (e) {
      let reason = "launch_failed";
      if (signal.aborted) reason = signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled";
      else if (e instanceof Fault && Object.hasOwn(checkReasons, e.context?.reason)) reason = e.context.reason;
      this.checkFailure = {
        stage: "numpy", reason, elapsed_ms: Math.round(performance.now() - started),
        ...(reason === "timeout" && { limit_ms: limit }),
        ...(reason === "process_exit" && Number.isInteger(e.context?.exit_code) && { exit_code: e.context.exit_code }),
        ...(reason === "process_exit" && e.context.exception && { exception: e.context.exception }),
        ...(reason === "process_exit" && Number.isInteger(e.context.winerror) && { winerror: e.context.winerror }),
        ...(checkSystemCodes.has(e?.code) && { system_code: e.code }),
      };
      throw fault("CHECK_FAILED");
    }
  }
  // A superseded version may serve a run another Host launched before the switch (≤ 600 s).
  // Remove it once the current version has been active longer than any run can last.
  prune(now = Date.now()) {
    const manifest = this.manifest;
    const current = this.activeDir();
    if (!current) return [];
    let since;
    try {
      since = fs.statSync(path.join(current, ".checked")).mtimeMs;
    } catch {
      return [];
    }
    const removed = [];
    for (const name of fs.readdirSync(this.base)) {
      const dir = path.join(this.base, name);
      const superseded =
        name.startsWith(manifest.sha256 + "-") && /^[a-f0-9-]+$/.test(name) &&
        dir !== current && now - since >= retainMs;
      let abandoned = false;
      if (name.startsWith(".preparing-") && !this.work) {
        try {
          abandoned = now - fs.statSync(dir).mtimeMs >= retainMs;
        } catch {
          continue;
        }
      }
      if (!superseded && !abandoned) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        removed.push(name);
      } catch (e) {
        logUnexpected(this.ctx, "setup prune", e);
      }
    }
    return removed;
  }
  async install(input) {
    const manifest = this.manifest;
    if (!input && (this.installed() || this.external()) && !this.forcePack) {
      try {
        const current = this.activeDir();
        await this.check(current ? this.paths(current) : this.runtime());
        return;
      } catch (e) {
        this.forcePack = true;
        throw e;
      }
    }
    if (!manifest) throw fault("WRONG_PLATFORM");
    checkPlatform(this.system.platform, this.system.arch);
    if (!input && !fs.existsSync(this.bundled) && !this.online)
      throw fault("PACKAGE_MISSING");
    fs.mkdirSync(this.base, { mode: 0o700, recursive: true });
    this.prune();
    const stat = fs.statfsSync(this.base);
    checkSpace(stat.bavail * stat.bsize, manifest);
    const stage = fs.mkdtempSync(path.join(this.base, ".preparing-"));
    try {
      const archive = path.join(stage, "runtime.zip"),
        dir = path.join(stage, "contents");
      this.phase = "verifying";
      const hash = createHash("sha256");
      let bytes = 0;
      let incoming = input;
      if (!incoming && fs.existsSync(this.bundled))
        incoming = fs.createReadStream(this.bundled);
      if (!incoming) {
        const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(600000)]);
        const response = await releaseAsset(this.online, signal);
        incoming = Readable.fromWeb(response.body);
      }
      await pipeline(
        incoming,
        new Transform({
          transform: (chunk, _encoding, cb) => {
            bytes += chunk.length;
            if (bytes > manifest.bytes) return cb(fault("PACKAGE_INVALID"));
            hash.update(chunk);
            this.percent = Math.floor((50 * bytes) / manifest.bytes);
            cb(null, chunk);
          },
        }),
        fs.createWriteStream(archive, { flags: "wx", mode: 0o600 }),
        { signal: this.abort.signal },
      );
      if (bytes !== manifest.bytes || hash.digest("hex") !== manifest.sha256)
        throw fault("PACKAGE_INVALID");
      this.phase = "extracting";
      fs.mkdirSync(dir, { mode: 0o700 });
      await unpack(archive, dir, manifest, this.abort.signal);
      this.percent = 90;
      await this.check(this.paths(dir));
      this.abort.signal.throwIfAborted();
      if (this.runs.active) throw fault("RUN_ACTIVE");
      fs.writeFileSync(path.join(dir, ".checked"), manifest.sha256, {
        mode: 0o600,
      });
      // Atomically switch a tiny pointer; retained version directories keep active workers safe.
      const directory = manifest.sha256 + "-" + randomUUID();
      fs.renameSync(dir, path.join(this.base, directory));
      writeJson(this.pointer, { directory });
      this.forcePack = false;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  async close() {
    this.abort.abort();
    await this.work;
  }
  registerUpload(api) {
    this.ctx.effect(() =>
      this.ctx.webServer.register({
        kind: "exact",
        path: api + "/setup-upload",
        auth: "required",
        handler: async (req, res, peer) => {
          try {
            requireOwner(requirePeer(this.ctx.connection, req, peer));
            if (
              req.method !== "POST" ||
              req.headers["content-type"] !== "application/zip"
            )
              throw new Fault("EXPECTED_ZIP", 415);
            this.projects.authorize(
              req.headers["x-aw-session"],
              req.headers["x-aw-project"],
              String(req.headers["x-aw-capability"] || ""),
            );
            if (!this.manifest) throw fault("WRONG_PLATFORM");
            if (
              req.headers["content-length"] &&
              Number(req.headers["content-length"]) !== this.manifest.bytes
            )
              throw fault("PACKAGE_INVALID");
            if (this.work) throw new Fault("SETUP_BUSY", 409);
            this.start(req);
            await this.work;
            if (this.error) throw fault(this.error);
            res.writeHead(200, {
              "content-type": "application/json",
              "cache-control": "no-store",
            });
            res.end(JSON.stringify({ build: BUILD, value: this.status() }));
          } catch (e) {
            res.writeHead(e instanceof Fault ? e.status : 500, {
              "content-type": "application/json",
            });
            res.end(
              JSON.stringify({
                error: e instanceof Fault ? e.code : "SETUP_FAILED",
              }),
            );
          }
        },
      }),
    );
  }
}
