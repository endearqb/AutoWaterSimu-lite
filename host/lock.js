import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Fault } from "../shared/document.js";

// The gate guards a few synchronous file operations; an older one was left by a crash.
const gateTimeoutMs = 10000;
// Shared across plugin reloads so a lease with this PID can be told apart from a predecessor's.
const held = (globalThis[Symbol.for("autowatersimu.writer.leases")] ??= new Set());
const busy = () => new Fault("WRITER_BUSY", 409);

export function bootId(platform = process.platform) {
  try {
    if (platform === "linux")
      return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
    if (platform === "darwin")
      return (
        execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
          encoding: "utf8",
          timeout: 2000,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim() || null
      );
  } catch {
    // Without a boot identity only the PID check applies.
  }
  return null;
}
export function alive(pid, kill = process.kill.bind(process)) {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    // The process exists but belongs to another user.
    if (e.code === "EPERM") return true;
    throw e;
  }
}
export const currentHost = () => ({ pid: process.pid, boot: bootId(), alive });

function abandoned(text, host) {
  let old;
  try {
    old = JSON.parse(text);
  } catch {
    // Leases are published whole; a partial one predates that and has no live writer.
    return true;
  }
  const pid = typeof old === "number" ? old : old?.pid;
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw new Fault("WRITER_LEASE_INVALID", 409);
  // After a reboot the recorded PID may name an unrelated process.
  if (host.boot && typeof old?.boot === "string" && old.boot !== host.boot)
    return true;
  if (pid === host.pid) return !held.has(old?.nonce);
  return !host.alive(pid);
}
function enterGate(gate) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(gate, { mode: 0o700 });
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let stale;
    try {
      stale = Date.now() - fs.statSync(gate).mtimeMs >= gateTimeoutMs;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      continue;
    }
    if (!stale || attempt) break;
    fs.rmSync(gate, { recursive: true, force: true });
  }
  throw busy();
}
function publish(file, owner) {
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, owner, { flag: "wx", mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
  } catch (e) {
    if (e.code === "EEXIST") throw busy();
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Serialize lease acquisition, including stale-owner recovery, across local Hosts.
export function acquireWriter(root, host = currentHost()) {
  const file = path.join(root, ".aw-writer.lock"),
    gate = file + ".acquiring",
    nonce = randomUUID();
  const owner = JSON.stringify({
    pid: host.pid,
    nonce,
    ...(host.boot ? { boot: host.boot } : {}),
  });
  enterGate(gate);
  try {
    if (fs.existsSync(file)) {
      if (!abandoned(fs.readFileSync(file, "utf8"), host)) throw busy();
      fs.rmSync(file, { force: true });
    }
    publish(file, owner);
  } finally {
    fs.rmdirSync(gate);
  }
  held.add(nonce);
  const release = () => {
    held.delete(nonce);
    process.removeListener("exit", release);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === owner)
      fs.unlinkSync(file);
  };
  process.once("exit", release);
  return release;
}
