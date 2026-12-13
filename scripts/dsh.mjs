import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import semver from "semver";
import manifest from "../package.json" with { type: "json" };

export const repo = path.resolve(import.meta.dirname, "..");
export const runtime = path.join(repo, ".runtime");
const cli = path.join(runtime, "dsh03-tools/node_modules/@deepseek-ai/dsh/lib/bin.js");

export function hostEnvironment(dir, parent = process.env) {
  // An outer DSH session or another development shell may already specify a project or worker.
  const env = Object.fromEntries(
    Object.entries(parent).filter(([key]) => !/^(AW_|DSH_|DEEPSEEK_API_KEY$|NODE_PATH$)/i.test(key)),
  );
  return {
    ...env,
    DSH_HOME: path.join(dir, "dsh"),
    DSH_DOCUMENTS_HOME: path.join(dir, "documents"),
    DSH_AGENTS_HOME: path.join(dir, "agents"),
  };
}

export function liteHost(dir, profile) {
  if (!fs.existsSync(cli)) throw Error("未安装 Lite 的 DSH 工具链，请先运行 npm run setup:dsh");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = hostEnvironment(dir);
  const profileDir = path.join(env.DSH_HOME, "profiles", profile);
  const call = (args) =>
    execFileSync(process.execPath, [cli, ...args], {
      env,
      cwd: dir,
      encoding: "utf8",
      timeout: 180000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const version = call(["--version"]).trim();
  if (!semver.satisfies(version, manifest.engines.dsh, { includePrerelease: true })) {
    throw Error(`DSH ${version} 与 Lite 不兼容，请重新运行 npm run setup:dsh`);
  }
  const profileArgs = ["--profile", profile];
  if (!fs.existsSync(path.join(profileDir, "package.json"))) {
    call([...profileArgs, "--from-default-profile", "web", "--dump-config"]);
  }
  return {
    version,
    profileDir,
    install: (spec) => call(["plugin", ...profileArgs, "add", spec]),
    config: () => call([...profileArgs, "--dump-config"]),
    start: (port, stdio) =>
      spawn(process.execPath, [cli, ...profileArgs, "--port", String(port), "--no-open"], {
        env,
        cwd: dir,
        stdio,
      }),
  };
}

if (import.meta.main) {
  const port = Number(process.env.AW_LITE_DEV_PORT ?? 35846);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("AW_LITE_DEV_PORT 必须是 1–65535 的整数");
  const host = liteHost(path.join(runtime, "dev-current"), "aw-lite-dev");
  host.install(repo);
  if (!host.config().includes(manifest.name)) throw Error("Lite 未加载到开发 profile");
  const child = host.start(port, "inherit");
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
  const [code, signal] = await once(child, "exit");
  process.exitCode = code ?? (["SIGINT", "SIGTERM"].includes(signal) ? 0 : 1);
}
