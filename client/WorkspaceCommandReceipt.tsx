import React from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { startCommand } from "../shared/workspace-commands.js";
import css from "./MainPanel.module.css";

export type WorkspaceCommandOutcome = { kind: string; text?: string };

const failures: Record<string, string> = {
  PROJECT_ACCESS_DENIED: "无法访问这个项目，请在原会话中使用最新的恢复文件。",
  PROFILE_TOOLSET_MISMATCH: "当前会话的工具配置与插件不兼容。",
  PICKER_UNAVAILABLE: "无法打开文件夹选择器，请使用默认位置。",
  INVALID_LOCATION: "所选文件夹不可用，请重新选择。",
  LOCATION_UNWRITABLE: "无法写入所选文件夹，请选择其他位置。",
};

export default function WorkspaceCommandReceipt({ command, outcome, reopen }: {
  command: typeof startCommand;
  outcome: WorkspaceCommandOutcome | null;
  reopen: () => void;
}) {
  const result = outcome?.text;
  const needsChoice = result === "INVALID_BIND" || result === command.guidance;
  const failed = outcome?.kind === "error";
  let message = "正在处理…";
  if (needsChoice) message = command.guidance;
  else if (failed) message = failures[result ?? ""] ?? "项目暂时无法打开，请重试。";
  else if (outcome) {
    if (result === "CANCELLED") message = "已取消";
    else message = command.entry === "start" ? "项目已绑定当前会话" : "已绑定当前会话";
  }
  return (
    <div className={css.receipt}>
      {needsChoice || failed
        ? <Button variant="outline" size="sm" onClick={reopen}>{command.title}</Button>
        : <strong>{command.title}</strong>}
      <span>{message}</span>
    </div>
  );
}
