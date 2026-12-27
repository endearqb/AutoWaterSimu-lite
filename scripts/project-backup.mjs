#!/usr/bin/env node
// Standalone, read-only source. Use the same verifier and format as the workbench.
import fs from "node:fs";
import path from "node:path";
import { createBackup } from "../host/backup-data.js";

const [folder, output, ...extra] = process.argv.slice(2);
const format = output && path.extname(output).slice(1).toLowerCase();
if (!folder || !["zip","json"].includes(format) || extra.length) {
  console.log("用法  node scripts/project-backup.mjs <含 model.json 的单个项目目录> <新的备份.zip 或 .json>");
  if (folder !== "--help" && folder !== "-h") process.exitCode = 2;
} else {
  try {
    const {bytes,summary} = createBackup(folder,format);
    const fd = fs.openSync(output,"wx",0o600);
    try {
      fs.writeFileSync(fd,bytes);
      fs.fsyncSync(fd);
    } catch (error) {
      fs.closeSync(fd);
      fs.unlinkSync(output);
      throw error;
    }
    fs.closeSync(fd);
    console.log("完整备份已生成",output,summary);
  } catch (error) {
    console.error("备份失败",error.code ?? "",error.message);
    process.exitCode = 1;
  }
}
