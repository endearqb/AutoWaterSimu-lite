import { parentPort, workerData as task } from "node:worker_threads";
import { Fault } from "../shared/fault.js";
import { createBackup, inspectBackup } from "./backup-data.js";
import { hashBytes, inputFile } from "./backup-format.js";

async function execute() {
  if (task.operation === "export")
    return createBackup(task.folder,"zip",{sourceId:task.modelId,sourceOwner:task.owner});
  const {bytes,identity} = task.file ? inputFile(task.file) : {bytes:Buffer.from(task.bytes)};
  const hash = hashBytes(bytes);
  if (task.expected && (hash !== task.expected.hash || identity !== task.expected.identity))
    throw new Fault("BACKUP_CHANGED",409,"备份文件已替换或内容已改变，请重新选择并预览");
  const {preview, files} = await inspectBackup(bytes,task.owner,task.targetId);
  return task.operation === "preview" ? {hash,identity,preview} : {files};
}

try {
  const value = await execute();
  parentPort.postMessage({value});
} catch (error) {
  const fault = error instanceof Fault ? error : new Fault("INVALID_BACKUP",422,
    error.path ? "项目或备份文件不可读，请检查路径和权限" : "无法核验项目备份");
  parentPort.postMessage({error:{code:fault.code,message:fault.message,status:fault.status}});
}
