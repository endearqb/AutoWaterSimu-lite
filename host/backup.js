import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { addAbortSignal } from "node:stream";
import { Worker } from "node:worker_threads";
import { Fault } from "../shared/fault.js";
import { backupLimit, memberLimit, limit } from "./backup-format.js";

const changed = () => new Fault("PROJECT_CHANGED",409,"项目、修订或目录已改变，请重新预览");
export function backupOwner(peer) {
  if (peer?.principal?.kind !== "owner" || peer.signal?.aborted)
    throw new Fault("OWNER_REQUIRED",403,"完整备份和恢复需要宿主所有者操作");
}

async function readUpload(body, signal) {
  if (body instanceof Uint8Array) {
    limit(body.length > 0 && body.length <= backupLimit,"备份为空或超过 256 MiB");
    return body;
  }
  const size = Number(body?.headers?.["content-length"] ?? 0);
  limit(Number.isSafeInteger(size) && size >= 0 && size <= backupLimit,"备份超过 256 MiB");
  let total = 0;
  const parts = [];
  for await (const chunk of addAbortSignal(signal,body)) {
    signal.throwIfAborted();
    total += chunk.length;
    limit(total <= backupLimit,"备份超过 256 MiB");
    parts.push(chunk);
  }
  if (!total || (size && size !== total)) throw new Fault("INVALID_BACKUP",422,"请重新选择完整备份文件");
  return Buffer.concat(parts,total);
}

// Large archives stay out of the main event loop. No workspace writes are
// performed by a parser. Only the host can install a verified set of files.
async function runWorker(task,signal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./backup-thread.js",import.meta.url),{workerData:task,
    resourceLimits:{maxOldGenerationSizeMb:1024}});
  const failed = () => new Fault("BACKUP_READ_FAILED",422,"无法读取备份，请检查文件结构和大小");
  let abort;
  try {
    return await new Promise((resolve,reject)=>{
      abort = () => reject(new Fault("CANCELLED",409,"备份操作已取消"));
      signal.addEventListener("abort",abort,{once:true});
      worker.once("error",()=>reject(failed()));
      worker.once("exit",()=>reject(failed()));
      worker.once("message",({value,error})=>error
        ? reject(new Fault(error.code,error.status,error.message)) : resolve(value));
    });
  } finally {
    signal.removeEventListener("abort",abort);
    await worker.terminate();
  }
}

export class Backups {
  sources = new WeakMap();
  ready = new WeakMap();
  constructor(projects) { this.projects = projects; }
  idle() { return this.active?.promise; }
  async run(entry,task,body,signal,finish) {
    if (this.active) throw new Fault("BACKUP_BUSY",409,"正在处理另一个备份，请稍后重试");
    const scope = this.projects.scope(entry);
    const cancel = AbortSignal.any([scope.signal,signal].filter(Boolean));
    this.active = Promise.withResolvers();
    try {
      if (body) task.bytes = await readUpload(body,cancel);
      const result = await runWorker({...task,owner:entry.sessionId},cancel);
      cancel.throwIfAborted();
      this.projects.assertScope(entry,scope);
      return finish ? await finish(result,cancel) : result;
    } finally {
      this.active.resolve();
      this.active = null;
    }
  }
  current(entry,args) {
    if (this.projects.catalog(entry).generation !== args.expected_generation) throw changed();
    return this.projects.current(entry,args.model_id,args.expected_revision);
  }
  async export(entry,args,signal) {
    const model = this.current(entry,args);
    const folder = path.dirname(this.projects.file(entry,model.project_id));
    const data = await this.run(entry,{operation:"export",folder,modelId:model.project_id},null,signal);
    this.current(entry,args);
    return data.bytes;
  }
  async preview(entry,args,{upload,file,signal,checkTurn}) {
    const scope = this.projects.scope(entry);
    this.current(entry,args);
    if (!file && !upload) throw new Fault("INVALID_BACKUP",422,"请先选择备份文件");
    const {hash,identity,preview} = await this.run(entry,{operation:"preview",file},upload,signal);
    if (checkTurn) await checkTurn();
    this.projects.assertScope(entry,scope);
    signal?.throwIfAborted();
    const model = this.current(entry,args);
    const catalog = this.projects.catalog(entry);
    const source = file ? "chat" : "workbench";
    const label = file || (typeof args.filename === "string" && args.filename) || "备份文件";
    preview.backup.filename = path.basename(label).slice(0,255);
    preview.backup.sha256 = hash;
    const proposal = this.projects.registerProposal(entry,model,{
      project_action:"restore_file",generation:catalog.generation,changes:[],preview,document_hash:hash,
    },source);
    // Store only a local path (for an explicit user request) and an immutable
    // fingerprint. Browser files are sent again on approval and never cached.
    this.sources.set(proposal,{file,identity,hash});
    return proposal;
  }
  async confirm(entry,args,peer,upload,signal) {
    backupOwner(peer);
    const p = this.projects.reviewedProposal(entry,args.proposal_id,args.digest);
    if (p.project_action !== "restore_file") throw new Fault("INVALID_DECISION",409);
    if (p.status === "applied") return p;
    const source = this.sources.get(p);
    if (p.status !== "pending" || !source || p.generation !== this.projects.catalog(entry).generation) throw changed();
    this.projects.assertScope(entry,this.projects.proposalScopes.get(p));
    this.projects.current(entry,p.project_id,p.base_revision);
    if (!source.file && !upload) throw new Fault("INVALID_BACKUP",422,"请重新选择备份并预览");
    const id = "p_"+randomUUID();
    return this.run(entry,{operation:"restore",targetId:id,file:source.file,expected:source},
      source.file ? null : upload,signal,async ({files},cancel)=>{
        backupOwner(peer);
        let stage;
        try {
          stage = await fs.promises.mkdtemp(path.join(this.projects.area(entry),".restore-"));
          for (const [name,data] of files) {
            cancel.throwIfAborted();
            limit(data.length <= memberLimit(name),"备份文件过大");
            const file = path.join(stage,name);
            await fs.promises.mkdir(path.dirname(file),{recursive:true,mode:0o700});
            await fs.promises.writeFile(file,data,{flag:"wx",mode:0o600,flush:true});
          }
          cancel.throwIfAborted();
          backupOwner(peer);
          const model = JSON.parse(Buffer.from(files.get("model.json")));
          if (model.project_id !== id) throw changed();
          // Only the final rename and catalog replacement are synchronous. Recheck
          // scope, proposal, revision and generation after the last file write.
          this.ready.set(p,{stage,model});
          return this.projects.decide(entry,p.proposal_id,"approve",args.digest);
        } catch (error) {
          if (stage) await fs.promises.rm(stage,{recursive:true,force:true});
          if (error instanceof Fault) throw error;
          if (cancel.aborted) throw new Fault("CANCELLED",409,"恢复操作已取消");
          throw new Fault("RESTORE_WRITE_FAILED",507,"保存副本失败，请检查可用空间和写入权限");
        } finally { this.ready.delete(p); }
      });
  }
  install(entry,catalog,p) {
    const ready = this.ready.get(p);
    if (!ready) throw new Fault("OWNER_REQUIRED",403,"请在工作台核对备份并确认恢复副本");
    const {stage,model} = ready, id = model.project_id;
    const dest = path.join(this.projects.area(entry),id);
    if (fs.existsSync(dest)) throw changed();
    fs.renameSync(stage,dest);
    try {
      catalog.items.push({id,name:model.editor.name});
      this.projects.switch(entry,catalog,id);
      this.sources.delete(p);
      return model;
    } catch (error) {
      fs.renameSync(dest,stage);
      throw error;
    }
  }
}
