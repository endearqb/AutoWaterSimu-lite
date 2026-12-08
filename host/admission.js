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

// Match the session resource checks of the DSH command and prompt entry points.
export function requireSessionAccess(ctx, peer, sessionId, action, args) {
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256) throw new Fault("INVALID_SESSION", 400);
  if (peer.principal?.kind === "owner") return;
  if (!peer.principal || ctx.get("remoteAccess")?.decide({
    principal: peer.principal, action, resources: [{ kind: "session", id: sessionId }], args,
  }).kind !== "allow") throw new Fault("PROJECT_ACCESS_DENIED", 403);
}
