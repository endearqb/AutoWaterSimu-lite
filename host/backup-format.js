import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";
import zipReader from "../lib/zip-reader.cjs";
import { checkUniqueKeys, parseDocumentText } from "../shared/document.js";
import { Fault } from "../shared/fault.js";
import { BUILD } from "../shared/version.js";

export const MiB = 1024 * 1024;
export const backupLimit = 256 * MiB;
export const entryLimit = 4096;
export const manifestName = "lite-manifest.json";
export const supportedBackupVersion = version => [BUILD, "0.3.1", "0.3.0"].includes(version);
export const hashBytes = bytes => createHash("sha256").update(bytes).digest("hex");
export const invalid = message => new Fault("INVALID_BACKUP", 422, message);
export function ensure(ok, message) { if (!ok) throw invalid(message); }
export function limit(ok, message) { if (!ok) throw new Fault("BACKUP_TOO_LARGE", 413, message); }
export const draftName = /^udm-draft(?:-[0-9a-f]{64})?\.json$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const utf8 = new TextDecoder("utf-8", {fatal:true});

export function parseMember(bytes, name) {
  try {
    const text = utf8.decode(bytes);
    if (name.endsWith("time_series.json") || name === "备份包") {
      // Large arrays have millions of values. Avoid allocating a reviver context per point.
      const value = JSON.parse(text);
      checkUniqueKeys(text);
      return value;
    }
    return parseDocumentText(text);
  } catch (err) {
    throw invalid(name + " · " + (err instanceof Fault ? err.message : "不是有效的 UTF-8 JSON"));
  }
}

// Only accept paths the storage layer itself can produce. No path from an archive
// is normalized, resolved against the host, or passed to an extraction command.
export function memberLimit(name) {
  if (name === manifestName) return MiB;
  if (name === "model.json") return 8 * MiB;
  // A persisted envelope can contain both a working copy and the last agent draft.
  if (draftName.test(name)) return 2 * MiB;
  const [group,id,...tail] = name.split("/");
  const leaf = tail.join("/");
  if (group==="batches" && uuid.test(id) && ["manifest.json","base.json","progress.json"].includes(leaf)) return 8*MiB;
  if (["runs","scenarios"].includes(group) && uuid.test(id)) {
    if (["job.json","model.snapshot.json","reference-input.json"].includes(leaf)) return 8 * MiB;
    if (group === "scenarios" && leaf === "scenario.json") return MiB;
    if (group === "runs") {
      if (["run.json","result.json"].includes(leaf)) return MiB;
      if (leaf === "artifacts/jobs/job_" + id + "/time_series.json") return 64 * MiB;
    }
  }
  throw invalid("备份条目路径无效 · " + name.slice(0,180));
}

export class Members extends Map {
  bytes = 0;
  check(name, size) {
    ensure(!this.has(name), "重复条目 · " + name);
    limit(this.size < entryLimit, "备份超过 4,096 个条目");
    limit(Number.isSafeInteger(size) && size > 0 && size <= memberLimit(name), name + " · 单文件大小超限或为空");
    limit(this.bytes + size <= backupLimit, "解包数据超过 256 MiB · " + name);
  }
  set(name, bytes) {
    this.check(name, bytes.length);
    this.bytes += bytes.length;
    return super.set(name, bytes);
  }
}

function regular(file, max) {
  const stat = fs.lstatSync(file, {bigint:true});
  ensure(stat.isFile() && fs.realpathSync(file) === file, "只允许读取普通文件，不能使用链接 · " + path.basename(file));
  limit(stat.size > 0 && stat.size <= max, path.basename(file) + " · 文件为空或大小超限");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

function canonicalParent(file) {
  const absolute = path.resolve(file);
  return path.join(fs.realpathSync(path.dirname(absolute)),path.basename(absolute));
}

export function inputFile(file) {
  ensure(typeof file === "string" && path.isAbsolute(file) && /\.(zip|json)$/i.test(file), "请指定本机 ZIP 或 JSON 备份的绝对路径");
  ensure(!/^[\\/]{2}/.test(file) && (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(file)),
    "请指定本机文件，不能使用网络共享路径");
  const resolved = canonicalParent(file);
  const identity = regular(resolved, backupLimit);
  const bytes = fs.readFileSync(resolved);
  ensure(regular(resolved, backupLimit) === identity, "读取期间备份文件发生变化");
  return {identity, bytes};
}

export function readProject(folder) {
  const root = canonicalParent(folder);
  const checkedDir = dir => {
    ensure(!fs.lstatSync(dir).isSymbolicLink() && fs.statSync(dir).isDirectory() &&
      fs.realpathSync(dir) === dir, "项目目录不能是链接 · " + path.basename(dir));
    return fs.readdirSync(dir).sort();
  };
  const files = new Members(), stamps = new Map();
  function add(name) {
    try {
      const file = path.join(root,name);
      const stat = regular(file,memberLimit(name));
      files.check(name,fs.statSync(file).size);
      files.set(name,fs.readFileSync(file));
      stamps.set(file,stat);
    } catch (error) {
      if (error instanceof Fault) throw new Fault(error.code,error.status,name+" · "+error.message);
      throw invalid("项目文件缺失或不可读 · "+name);
    }
  }
  const lists = new Map();
  function records(dir) {
    const rows = checkedDir(dir).filter(id=>!id.startsWith("."));
    lists.set(dir,rows.join("/"));
    return rows;
  }
  const list = checkedDir(root);
  add("model.json");
  for (const name of list.filter(n => n.startsWith("udm-draft") && n.endsWith(".json"))) add(name);
  for (const group of ["runs","scenarios","batches"]) {
    if (!list.includes(group)) continue;
    const dir = path.join(root,group);
    for (const id of records(dir)) {
      ensure(uuid.test(id), "无法识别记录目录 · " + group + "/" + id);
      const names = checkedDir(path.join(dir,id));
      const prefix = group + "/" + id + "/";
      if (group==="batches") {
        for (const name of ["manifest.json","base.json","progress.json"]) add(prefix+name);
        continue;
      }
      const receipt = prefix + (group === "runs" ? "run.json" : "scenario.json");
      add(receipt);
      add(prefix+"model.snapshot.json");
      add(prefix+"job.json");
      if (names.includes("reference-input.json")) add(prefix+"reference-input.json");
      if (group === "runs" && parseMember(files.get(receipt),receipt).status === "succeeded") {
        add(prefix+"result.json");
        add(prefix+"artifacts/jobs/job_"+id+"/time_series.json");
      }
    }
  }
  const relevant = list => list.filter(n=>draftName.test(n) || n === "runs" || n === "scenarios" || n === "batches").join("/");
  ensure(relevant(checkedDir(root)) === relevant(list),"备份期间草稿或历史目录有变动，请重试");
  for (const [dir,names] of lists)
    ensure(checkedDir(dir).filter(n=>!n.startsWith(".")).join("/") === names,"备份期间运行或工况有变动，请重试");
  for (const [file,stat] of stamps)
    ensure(regular(file,backupLimit) === stat, "备份期间文件被修改，请重试 · " + path.basename(file));
  return files;
}

// ZIP32, single disk, no extensions. The 256 MiB budget keeps all offsets in range.
function zipBytes(files) {
  const blocks = [], directory = [];
  let offset = 0;
  for (const [name,raw] of files) {
    const file = Buffer.from(name), data = deflateRawSync(raw,{level:5});
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50,0);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x800,6);
    header.writeUInt16LE(8,8);
    header.writeUInt16LE(33,12); // DOS 1980-01-01
    header.writeUInt32LE(crc32(raw),14);
    header.writeUInt32LE(data.length,18);
    header.writeUInt32LE(raw.length,22);
    header.writeUInt16LE(file.length,26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50,0);
    entry.writeUInt16LE(0x0314,4);
    header.copy(entry,6,4,30);
    entry.writeUInt32LE(0o100600 * 65536,38);
    entry.writeUInt32LE(offset,42);
    blocks.push(header,file,data);
    directory.push(entry,file);
    offset += header.length + file.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(files.size,8);
  end.writeUInt16LE(files.size,10);
  end.writeUInt32LE(directory.reduce((n,b)=>n+b.length,0),12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...blocks,...directory,end]);
}

export function encodeBackup(files, projectId, format) {
  const manifest = {schema_version:"aw_lite_backup.v1", source:"dsh-autowatersimu-lite",
    plugin_version:BUILD, project_id:projectId, created_at:new Date().toISOString(),
    files:Object.fromEntries(Array.from(files,([name,data])=>[name,hashBytes(data)]))};
  files.set(manifestName, Buffer.from(JSON.stringify(manifest)));
  ensure(["zip","json"].includes(format),"请选择 ZIP 或 JSON 格式");
  if (format === "json") limit(files.bytes <= backupLimit*0.75,"JSON 编码后超过 256 MiB，请使用 ZIP");
  const result = format === "zip" ? zipBytes(files) : Buffer.from(JSON.stringify({
    schema_version:"aw_project_backup.v1",
    files:Object.fromEntries(Array.from(files,([n,b])=>[n,b.toString("base64")]))
  }));
  limit(result.length <= backupLimit,"备份超过 256 MiB");
  return result;
}

async function readZip(bytes, files) {
  const zip = await zipReader.fromBufferPromise(bytes,{strictFileNames:true,autoClose:false});
  try {
    limit(zip.entryCount <= entryLimit,"备份超过 4,096 个条目");
    for await (const row of zip.eachEntry()) {
      const name = row.fileName, type = (row.externalFileAttributes >>> 16) & 0o170000;
      ensure((!type || type === 0o100000) && !(row.externalFileAttributes & 0x10) &&
        !row.isEncrypted() && [0,8].includes(row.compressionMethod), "不支持链接、目录或加密条目 · "+name);
      files.check(name,row.uncompressedSize);
      const pos = row.relativeOffsetOfLocalHeader;
      const n = bytes.readUInt16LE(pos+26);
      ensure(bytes.subarray(pos+30,pos+30+n).equals(Buffer.from(name)) &&
        bytes.readUInt16LE(pos+8) === row.compressionMethod,"ZIP 本地文件头与目录不符 · "+name);
      const chunks = [];
      let size = 0;
      for await (const chunk of await zip.openReadStreamPromise(row)) {
        size += chunk.length;
        limit(size <= row.uncompressedSize,"解压长度超过声明值 · "+name);
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      ensure(size === row.uncompressedSize && crc32(data) === row.crc32, "ZIP 校验失败 · "+name);
      files.set(name,data);
    }
  } finally { zip.close(); }
}

export async function decodeBackup(bytes) {
  limit(bytes.length > 0 && bytes.length <= backupLimit,"备份为空或超过 256 MiB");
  const files = new Members();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try { await readZip(bytes, files); }
    catch (err) { throw err instanceof Fault ? err : invalid("无法解压 ZIP，请检查文件完整性与条目路径"); }
  } else {
    const envelope = parseMember(bytes,"备份包");
    ensure(envelope?.schema_version === "aw_project_backup.v1" && envelope.files &&
      typeof envelope.files === "object" && !Array.isArray(envelope.files) && Object.keys(envelope).length === 2,
      "需要完整项目备份。普通模型 JSON 请使用「导入副本」");
    for (const [name,text] of Object.entries(envelope.files)) {
      ensure(typeof text === "string", name+" · 需要 Base64 数据");
      files.check(name,Buffer.byteLength(text,"base64"));
      const data = Buffer.from(text,"base64");
      ensure(data.toString("base64") === text, name+" · 无效 Base64");
      files.set(name,data);
    }
  }
  ensure(files.has("model.json"),"备份缺少 model.json");
  let manifest;
  if (files.has(manifestName)) {
    manifest = parseMember(files.get(manifestName),manifestName);
    ensure(manifest?.schema_version === "aw_lite_backup.v1" && manifest.source === "dsh-autowatersimu-lite" &&
      Object.keys(manifest).length === 6 && typeof manifest.project_id === "string" && manifest.project_id.length > 0 &&
      supportedBackupVersion(manifest.plugin_version) && typeof manifest.created_at === "string" &&
      Number.isFinite(Date.parse(manifest.created_at)) && manifest.files && !Array.isArray(manifest.files) &&
      Object.keys(manifest.files).length === files.size-1, "Lite 清单版本或条目数不符");
    files.bytes -= files.get(manifestName).length;
    files.delete(manifestName);
    for (const [name,raw] of files)
      ensure(manifest.files[name] === hashBytes(raw), name+" · 清单 SHA-256 不匹配");
  }
  return {files,manifest};
}
