import { Fault } from "../shared/fault.js";
import { bindCommand, startCommand } from "../shared/workspace-commands.js";
import { requireSessionAccess } from "./admission.js";

// These actions precede the workspace capability. The authenticated DSH peer must
// be able to operate this specific session before a credential can be established.
export async function enterWorkspace(ctx, projects, signal, peer, operation, data) {
  const { session_id: sessionId, capability_hash: hash, project_id: projectId, ticket, pick = false, blank = false } = data;
  const start = operation === "workspace-start";
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) throw new Fault("INVALID_BIND", 422);
  if (start ? typeof pick !== "boolean" || typeof blank !== "boolean" :
    typeof projectId !== "string" || !/^\S+$/.test(projectId) || typeof ticket !== "string" || !/^\S+$/.test(ticket))
    throw new Fault("INVALID_BIND", 422);
  const line = start ? "/" + startCommand.name + " " + hash + (pick ? " pick" : "") + (blank ? " blank" : "") :
    "/" + bindCommand.name + " " + projectId + " " + ticket + " " + hash;
  requireSessionAccess(ctx, peer, sessionId, "commands/execute", { agentId: sessionId, line, submittedAttachments: [] });
  const agent = ctx.agents.get(sessionId) ?? (await ctx.get("sessionController")?.resolveAgent(sessionId))?.agent;
  if (!agent || agent.id !== sessionId) throw new Fault("SESSION_UNAVAILABLE", 409);
  if (signal.aborted) return { cancelled: true };
  if (start) {
    let parent;
    if (pick && !projects.entries().some(entry => entry.sessionId === sessionId)) {
      const picker = ctx.get("directoryPicker")?.capability();
      if (picker?.kind !== "native") throw new Fault("PICKER_UNAVAILABLE", 422);
      try {
        parent = await picker.pick(signal);
      } catch {
        if (!signal.aborted) throw new Fault("PICKER_UNAVAILABLE", 422);
      }
      if (parent === null || signal.aborted) return { cancelled: true };
      if (typeof parent !== "string") throw new Fault("INVALID_LOCATION", 422);
    }
    return {project_id: projects.createWorkspace(sessionId, hash, parent, blank ? "udm_blank" : "mixed_tank").projectId};
  }
  projects.bind(sessionId, projectId, ticket, hash);
  return {project_id:projectId};
}
