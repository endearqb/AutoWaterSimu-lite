// A full-auto grant covers changes to this model, including renaming it. Catalog operations
// that create, switch or change other projects still go to the engineer for review.
export function settle(projects, entry, p, { pendingMessage, appliedMessage } = {}) {
  const mode = projects.applyMode(entry);
  const localEdit = !p.project_action || (p.project_action === "rename" && p.target_id === p.project_id);
  if (["archive", "restore", "restore_file"].includes(p.project_action) || mode === "confirm" || (mode === "full_auto" && !localEdit))
    return { ...p, next_action: "wait_for_user", confirmation_button: "确认并继续", ...(pendingMessage && { message: pendingMessage }) };
  const applied = projects.autoApply(entry, p);
  const saved = appliedMessage ?? ("直接保存" + (applied.applied_revision ? "，当前修订 " + applied.applied_revision : "") +
    "。请核对后继续。" + (p.binding_batch ? "" : "工程师可在右栏撤销本次修改。"));
  return { ...applied, apply_mode: mode, next_action: "continue",
    message: "已按「" + (mode === "full_auto" ? "全自动" : "自动应用") + "」" + saved };
}
