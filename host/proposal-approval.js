import { Fault } from "./projects.js";

const actionLine = {
  create: p => "新建并切换到 " + p.preview.name,
  select: p => "切换到 " + p.preview.name,
  rename: p => "重命名 " + p.target_name + " → " + p.preview.name,
  duplicate: p => "复制 " + p.target_name + " 为 " + p.preview.name + " 并切换",
  archive: p => "归档 " + p.target_name,
  restore: p => "恢复 " + p.target_name,
};

/** Summarises a pending proposal for the user's one-time DSH approval. */
export function approvalReason(p) {
  return [
    p.project_name + " · " + p.project_id + " · r" + p.base_revision,
    ...(p.project_action ? [actionLine[p.project_action](p)] : []),
    ...(p.topology_review ?? []),
    ...(p.override_batch??[]).flatMap(row=>row.changes.map(change=>
      row.node_id+" · "+change.name+" "+(change.before??"定义值")+" → "+(change.after??"定义值")+" "+change.unit)),
    ...(p.layout?.nodes.length ? ["调整 " + p.layout.nodes.length + " 个节点的位置"] : []),
    ...(p.layout?.edges.length ? ["调整 " + p.layout.edges.length + " 条连线的端口"] : []),
    ...p.changes.map(c => c.object_id + " " + c.field + " " + (c.component || "") + " " + c.old_value + " → " + c.value + " " + c.unit),
  ].join("\n");
}

/** Applies a pending proposal only after the user allows it once in DSH. */
export async function applyWithApproval(ctx, projects, entry, proposalId, exec, toolName) {
  const p = projects.proposal(entry, proposalId);
  if (p.status !== "pending") return p;
  if (p.project_action === "restore_file") throw new Fault("OWNER_REQUIRED",403,"完整备份只能由宿主所有者在工作台确认恢复");
  const approval = ctx.get("approval");
  if (!approval) throw new Fault("APPROVAL_UNAVAILABLE", 403);
  const response = await approval.request({
    agent: exec.agent,
    toolName,
    callId: exec.callId,
    reason: approvalReason(p),
    signal: exec.signal,
  });
  if (response !== "allowed-once") {
    if (p.status === "applied") return p;
    if (p.status === "pending") p.status = response === "rejected" ? "rejected" : "cancelled";
    throw new Fault("APPROVAL_" + response.toUpperCase(), 403);
  }
  exec.signal?.throwIfAborted();
  return projects.decide(entry, p.proposal_id, "approve", p.digest);
}
