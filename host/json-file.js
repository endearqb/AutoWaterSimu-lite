import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Fault } from "../shared/fault.js";

// Node does not expose directory handles suitable for fsync on Windows.
/** @param {string} directory */
export function syncDirectory(directory) {
  if (process.platform === "win32") return;
  let fd;
  try {
    fd = fs.openSync(directory, "r");
    fs.fsyncSync(fd);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string" ||
        !["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code)) throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const encode = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
const journal = root => path.join(root, ".aw-pending.json");
const conflict = () => new Fault("SAVE_RECOVERY_REQUIRED", 409, "上次保存未完成，文件已变化或不可访问，请检查项目目录");

const staged = (file, id) => path.join(path.dirname(file), ".aw-" + id + ".tmp");
const stage = (file, bytes) => fs.writeFileSync(file,bytes,{flag:"wx",mode:0o600,flush:true});

function replace(file, bytes) {
  const tmp = staged(file,randomUUID());
  try {
    stage(tmp,bytes);
    fs.renameSync(tmp, file);
  } finally {
    // A successful rename consumes the temporary file.
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

export function writeJson(file, value) {
  replace(file, encode(value));
}

function previous(file) {
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw conflict();
  try {
    if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw conflict();
    return fs.readFileSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return null;
  }
}

// The journal lives under the single writer's private root, never in an imported project.
// An interrupted transaction rolls back on startup. Never overwrite a subsequent external edit.
export function recoverWrites(root) {
  const pending = journal(root);
  if (!fs.existsSync(pending)) return;
  const {version, changes} = JSON.parse(previous(pending));
  if (version !== 1 || !Array.isArray(changes) || !changes.length) throw conflict();
  const restore = [];
  for (const {file, before, after, id} of changes) {
    if (typeof file !== "string" || !path.isAbsolute(file) ||
        !(file === path.join(root, "bindings.json") ||
          ["catalog.json","model.json",".aw-recovery.json","恢复项目.json"].includes(path.basename(file)))) throw conflict();
    if (!/^[a-f0-9-]{36}$/.test(id)) throw conflict();
    const now = previous(file);
    const original = before === null ? null : Buffer.from(before, "base64");
    if (original === null ? now === null : now?.equals(original)) continue;
    if (!now || checksum(now) !== after) throw conflict();
    restore.push([file, original]);
  }
  for (const {file,id} of changes) {
    const tmp = staged(file,id);
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  for (const [file, original] of restore.reverse()) {
    if (original === null) fs.unlinkSync(file);
    else replace(file, original);
  }
  fs.unlinkSync(pending);
}

export function writeGroup(root, pairs) {
  const pending = journal(root);
  if (fs.existsSync(pending)) throw conflict();
  const rows = pairs.map(([file, value]) => [file, encode(value)]);
  const changes = rows.map(([file, bytes]) => ({
    file, id:randomUUID(), before:previous(file)?.toString("base64") ?? null, after:checksum(bytes),
  }));
  writeJson(pending, {version:1, changes});
  try {
    // Reserve space for all new data before the first visible replacement.
    for (const [i, [file, bytes]] of rows.entries()) stage(staged(file,changes[i].id),bytes);
    for (const {file,id} of changes) fs.renameSync(staged(file,id),file);
    fs.unlinkSync(pending);
  } catch (error) {
    recoverWrites(root);
    throw error;
  }
}
