import { createUserMessage } from "@deepseek-ai/dsh-llm/message";
import { Fault } from "../shared/fault.js";

export async function decideFromWorkbench(ctx, projects, entry, { proposal_id, decision, digest }) {
  if (decision !== "approve_and_continue") return projects.decide(entry, proposal_id, decision, digest);
  const proposal = projects.reviewedProposal(entry, proposal_id, digest);
  if (proposal.source !== "chat") throw new Fault("INVALID_DECISION");
  const needsDelivery = () => proposal.status === "pending" || proposal.continuation === "failed";
  if (!needsDelivery()) return projects.decide(entry, proposal_id, "approve", digest);

  const agent = ctx.agents.get(proposal.owner) ??
    (await ctx.get("sessionController")?.resolveAgent(proposal.owner))?.agent;
  // Resolving a restored session may have yielded to another decision or project switch.
  if (!needsDelivery()) return projects.decide(entry, proposal_id, "approve", digest);
  if (!agent || agent.id !== proposal.owner) {
    if (proposal.status === "applied") throw deliveryFailure(proposal);
    throw new Fault("SESSION_UNAVAILABLE", 409, "暂时无法连接原会话。请重试，或选择「仅应用」。");
  }
  const applied = projects.decide(entry, proposal_id, "approve", digest);
  const projectId = applied.active_project_id ?? applied.project_id;
  if (applied.continuation === "failed") {
    if (projects.latest.get(entry.sessionId) !== proposal_id) throw new Fault("PROPOSAL_SUPERSEDED", 409);
    projects.current(entry, projectId, applied.applied_revision);
  }
  const summary = "已应用修订 " + applied.applied_revision + "，继续建模";
  try {
    // followup enqueues a separate turn even if the preview's turn is still finishing.
    agent.followup(createUserMessage({
      source: { kind: "autowater-proposal", form: "notice", summary, proposalId: proposal_id, projectId, revision: applied.applied_revision },
      content: [{ type: "text", text: "用户在工作台选择了「确认并继续」。已保存项目 " + projectId +
        " 的修订 " + applied.applied_revision + "。请先读当前项目概览，再继续原任务中尚未完成的下一批；每批仍提交预览供用户确认。若任务已完成，请汇总结果并结束。需要用户决定的参数请先提问。" }],
    }));
    applied.continuation = "queued";
  } catch {
    applied.continuation = "failed";
    throw deliveryFailure(applied);
  }
  return applied;
}

function deliveryFailure(proposal) {
  return new Fault("CONTINUATION_FAILED", 503, "修订 " + proposal.applied_revision + " 已保存，助手暂未收到回执。");
}
