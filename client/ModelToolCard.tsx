// Transcript row for aw_read_model, aw_update_model, aw_batch and aw_project. Every row offers the
// workbench; a row that reports an unbound session or a preview waiting for the engineer
// opens it once by itself, but only when the result arrives while the row is on screen.
import React, { useEffect, useRef } from "react";
import { Button, IconLayersOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { WorkbenchParams } from "./openWorkbench";
import { batchState } from "./BatchProgress";
import css from "./ModelToolCard.module.css";

type Block = {
  args?: { text?(name: string): string | undefined };
  content?: readonly { type: string; text?: string }[];
  isError?: boolean;
  error?: { code?: string; reason?: string };
};
type Reply = {
  error?:string; detail?:string; kind?:string; sim_batch_id?:string; state?:string;
  first_error?:{message?:string}; total?:number;
  bound?: boolean; next_action?: string; preview?: { name?: string }; status?: string;
  applied_revision?: number; draft_revision?: number; name?: unknown; revision?: unknown; projects?: unknown[];
  drafts?: unknown[]; passed?: number;
};
export type ModelToolCardProps = { callId: string; toolName: string; phase: "preparing" | "start" | "result"; block: Block; inspect?: () => void };

const titles: Record<string, Record<string, string>> = {
  aw_batch: { "": "批量试算", status: "读取批次进度", results: "读取工况结果", cancel: "取消批次" },
  aw_read_model: { object: "读取模型对象", review: "审查模型提案", "": "读取模型", hydraulics: "读取水力工况", catalog: "读取反应目录", transfer_chain: "检查传质链", overview: "读取模型概况" },
  aw_update_model: { "": "修改模型", preview: "模型修改预览", apply: "应用模型修改", udm_draft: "UDM 草稿",
    batch_override: "逐池参数覆盖", udm_validate: "UDM 校验", bind_model_version: "绑定模型版本" },
  aw_project: { "": "项目操作", list: "读取项目列表", create: "新建项目", select: "切换项目", rename: "重命名项目",
    duplicate: "复制项目", archive: "归档项目", restore: "恢复项目", restore_file: "预览完整备份", apply: "应用项目操作" },
};
const argument = { aw_batch: "action", aw_read_model: "view", aw_update_model: "mode", aw_project: "action" } as const;

// Calls already opened in this page; a remount of the same row never opens again.
const opened = new Set<string>();

function parse(block: Block): Reply | null {
  try {
    const v = JSON.parse(block.content?.find((c) => c.type === "text")?.text ?? "");
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function outcome(v: Reply | null, block: Block): { text: string; label: string; params: WorkbenchParams; open: boolean } {
  const plain = { label: "打开工作台", params: {}, open: false };
  if (block.isError || !v) {
    const reason = block.error?.reason ?? block.error?.code ?? block.content?.find((c) => c.type === "text")?.text?.split("\n", 1)[0];
    return { ...plain, text: "未完成" + (reason ? " · " + reason : "") };
  }
  if (v.error) return { ...plain, text: "未完成 · " + (v.detail || v.error) };
  if (v.kind === "simulation_batch" && v.sim_batch_id) {
    const text = [v.name || v.sim_batch_id.slice(0,8), v.state && batchState(v.state),
      v.total && v.total+" 行", v.first_error?.message].filter(Boolean).join(" · ");
    return { text, label: "查看工况", params: { aw_batch: v.sim_batch_id }, open: v.next_action === "wait_for_user" };
  }
  if (v.bound === false) return { text: "本会话还没有项目", label: "开始建模", params: { aw_entry: "start" }, open: true };
  if (v.next_action === "wait_for_user")
    return { ...plain, text: "等待在右栏确认" + (v.preview?.name ? " · " + v.preview.name : ""), label: "查看预览", open: true };
  if (v.status === "applied") return { ...plain, text: "已应用" + (v.applied_revision ? " · 修订 " + v.applied_revision : "") };
  if (v.status === "draft" && Array.isArray(v.drafts)) return { ...plain, text: "草稿 · " + v.drafts.length + " 个池 · 校验通过 " + (v.passed ?? 0) };
  if (v.status === "draft") return { ...plain, text: "草稿 · 修订 " + v.draft_revision };
  if (typeof v.name === "string")
    return { ...plain, text: v.name + " · 修订 " + v.revision + ((v.projects?.length ?? 0) > 1 ? " · " + v.projects?.length + " 个项目" : "") };
  return { ...plain, text: typeof v.revision === "number" ? "修订 " + v.revision : "已完成" };
}

export default function ModelToolCard({ callId, toolName, phase, block, inspect, open }: ModelToolCardProps & { open(params: WorkbenchParams): void }) {
  // Rows replayed from history or restored by a refresh mount with their result already in.
  const live = useRef(phase !== "result");
  const kind = block.args?.text?.(argument[toolName as keyof typeof argument]) ?? "";
  const table = titles[toolName] ?? {};
  const title = table[kind] ?? table[""] ?? toolName;
  const result = phase === "result" ? outcome(parse(block), block) : null;
  useEffect(() => {
    if (!result?.open || !live.current || opened.has(callId)) return;
    opened.add(callId);
    open(result.params);
  }, [result?.open, callId]);
  const icon = <span className={css.icon} aria-hidden><IconLayersOutlineRegular size={14} /></span>;
  if (!result) return <span className={css.row}>{icon}<span className={css.title}>{title}…</span></span>;
  return (
    <span className={css.row} data-tone={block.isError ? "error" : undefined}>
      {icon}
      <span className={css.title}>{title}</span>
      <span className={css.sep} aria-hidden />
      <span className={css.text}>{result.text}</span>
      <Button variant="outline" size="sm" data-dsh-control onClick={() => open(result.params)}>{result.label}</Button>
      {inspect && <Button variant="ghost" size="sm" data-dsh-control onClick={inspect}>详情</Button>}
    </span>
  );
}
