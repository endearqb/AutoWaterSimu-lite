import {Fault} from "./projects.js";

// alpha.2 passes the authenticated peer to required routes. rc.2 delegates admission to the handler.
export function requirePeer(connection, req, peer) {
  if (peer) {
    if (peer.signal.aborted) throw new Fault("UNAUTHENTICATED", 401);
    return peer;
  }
  const admission = connection.admit?.(req);
  if (!admission?.peer) throw new Fault("UNAUTHENTICATED", admission?.rejection ?? 401);
  return admission.peer;
}

const ownerRequired = file => new Fault("OWNER_REQUIRED", 403, file ?
  "只有宿主所有者可以指定本机备份文件" : "共享计算环境只能由宿主所有者安装或修复");

export function requireOwner(peer) {
  if (peer?.principal?.kind !== "owner" || peer.signal?.aborted) throw ownerRequired();
}

// DSH rc.2 records a principal on remote prompts only. Tool arguments cannot prove ownership.
export async function requireOwnerTurn(ctx, exec, explicitFile) {
  const session = exec.agent?.session;
  // A path embedded in another file name (or a URL) is not permission to read it.
  const pathMention = explicitFile && new RegExp(
    "(?:^|[\\s`'\"“‘「（(：:=，、]|[\\p{Script=Han}])" + RegExp.escape(explicitFile) +
    "(?=$|[\\s`'\"”’」）)，。、；！？,;!?]|[\\p{Script=Han}])","u");
  const start = session && ctx.agents.turnBoundaryOf?.(session)?.openTurnStartSeq;
  if (!Number.isSafeInteger(start) || start < 0 || !session.isOwnSeq(start)) throw ownerRequired(explicitFile);
  const events = await session.readEvents();
  if (events[start]?.type !== "turn/start" || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== start)
    throw ownerRequired(explicitFile);
  let owner = false, named = false;
  for (let i = start+1; i < events.length; i++) {
    const event = events[i];
    if (!session.isOwnSeq(i) || event?.type !== "user/message") continue;
    const source = event.data?.source;
    if (source?.principal !== undefined && source.principal?.kind !== "owner") throw ownerRequired(explicitFile);
    if (source?.kind === "user") {
      owner = true;
      if (explicitFile && event.data.content?.some(part => part.type === "text" &&
          typeof part.text === "string" && pathMention.test(part.text))) named = true;
    }
  }
  if (!owner || exec.signal?.aborted) throw ownerRequired(explicitFile);
  if (explicitFile && !named) throw new Fault("EXPLICIT_FILE_REQUIRED",403,
    "请由宿主所有者在本轮消息中明确给出完整备份的绝对路径，或在工作台选择文件");
  return start;
}

// Match the session resource checks of the DSH command and prompt entry points.
export function requireSessionAccess(ctx, peer, sessionId, action, args) {
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256) throw new Fault("INVALID_SESSION", 400);
  if (peer.principal?.kind === "owner") return;
  if (!peer.principal || ctx.get("remoteAccess")?.decide({
    principal: peer.principal, action, resources: [{ kind: "session", id: sessionId }], args,
  }).kind !== "allow") throw new Fault("PROJECT_ACCESS_DENIED", 403);
}
