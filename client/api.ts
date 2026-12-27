import { BUILD, API } from "../shared/version.js";

export const desktopGrant = () => location.protocol === "dsh-app:";
export const workspacePath = (state: {workspace_directory?: string} | null) => state?.workspace_directory ?? "";
export const keyFor = (id: string) => "aw-lite-grant:" + id;

// Proxies and the host can answer with an HTML page; report the HTTP status instead of a parse error.
export async function readReply(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw Error(res.ok ? "HOST_REPLY_INVALID" : "HTTP " + res.status + (res.statusText ? " " + res.statusText : ""));
  }
}
/** A refused request. A located fault reads as its sentence; the code and place travel with it. */
export type HostError = Error & { code?: string; detail?: string; context?: FaultContext };
export type FaultContext = { object_type?: string; object_id?: string; object_label?: string; field?: string;
  component?: string; value?: unknown; unit?: string; node_id?: string; edge_id?: string };
export function hostError(data: { error?: string; detail?: string; context?: FaultContext }): HostError {
  const located = !!data.context && typeof data.detail === "string" && data.detail !== data.error;
  const err: HostError = Error(located ? data.detail : [data.error, data.detail !== data.error && data.detail].filter(Boolean).join(" · "));
  if (data.error) err.code = data.error;
  if (typeof data.detail === "string") err.detail = data.detail;
  if (data.context && typeof data.context === "object") err.context = data.context;
  return err;
}
export async function enterWorkspace(operation: "workspace-start" | "workspace-bind", session: string, options: Record<string, unknown>) {
  const res = await fetch(API + "/" + operation, {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: session, ...options }),
  });
  const data = await readReply(res);
  if (!res.ok) throw hostError(data);
  if (data.build !== BUILD) throw Error("HOST_BUILD_MISMATCH");
  return data as { project_id?: string; cancelled?: boolean };
}
export type BoundSession = { session_id: string; project_name: string; projects: number };
/** Sessions with a bound project that the signed-in user may open; names only, no credentials. */
export async function listBoundSessions(): Promise<BoundSession[]> {
  const res = await fetch(API + "/workspace-list", {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  const data = await readReply(res);
  if (!res.ok) throw hostError(data);
  if (data.build !== BUILD) throw Error("HOST_BUILD_MISMATCH");
  return data.sessions;
}
/** The canvas object a fault points at, if it is still in the project. */
export function located(g: { nodes: { id: string; data: Record<string, unknown> }[]; edges: { id: string; source: string; target: string }[] }, c?: FaultContext) {
  if (!c) return null;
  const name = (id: string) => String(g.nodes.find((n) => n.id === id)?.data.label || id);
  const edgeId = c.object_type === "edge" ? c.object_id : c.edge_id;
  const edge = edgeId ? g.edges.find((e) => e.id === edgeId) : undefined;
  if (edge) return { type: "edge" as const, id: edge.id, label: name(edge.source) + " → " + name(edge.target) };
  const nodeId = c.object_type === "node" ? c.object_id : c.node_id;
  const node = nodeId ? g.nodes.find((n) => n.id === nodeId) : undefined;
  return node ? { type: "node" as const, id: node.id, label: name(node.id) } : null;
}
export async function call(operation, session, grant, change = {}, signal) {
  const upload = operation === "backup-preview" || operation === "backup-confirm";
  const {file, ...backup} = change as {file?:File};
  const body = JSON.stringify({session_id:session,project_id:grant.project,...(upload ? backup : change)});
  const res = await fetch(API + "/" + operation, {
    method:"POST",credentials:"same-origin",signal,
    headers: {
      "Content-Type":upload ? "application/octet-stream" : "application/json",
      "X-AW-Capability":grant.cap,
      ...(upload && {"X-AW-Backup":encodeURIComponent(body)}),
    },
    body:upload ? (file ?? new Blob()) : body,
  });
  if (operation === "backup-download" && res.ok) {
    if (res.headers.get("content-type") !== "application/zip") throw Error("未收到 ZIP 备份");
    const blob = await res.blob();
    if (!blob.size) throw Error("备份为空");
    return blob;
  }
  const data = await readReply(res);
  if (!res.ok) throw hostError(data);
  if (data.build !== BUILD) throw Error("HOST_BUILD_MISMATCH");
  return data;
}
export type ReactorEditor = { node_id: string; node_label?: string; draft?: {revision: number; author: string; review?: { digest: string } | null} | null };
export type AgentMode = "confirm" | "auto" | "full_auto";
export type WorkspaceStamp = {
  catalog: {generation:number; items:{id:string; name:string}[]}; model: {project_id:string; revision:number; model_family:string};
  review?: {proposal_id:string; status:string; undoable?: boolean}; udm_editors?: ReactorEditor[]; apply_mode?: AgentMode; authorization_revision?: number;
};
export function editorsOf(state: {udm_editors?: ReactorEditor[]} | null): ReactorEditor[] {
  return state?.udm_editors ?? [];
}
export function draftSignature(state: Parameters<typeof editorsOf>[0]) {
  return JSON.stringify(editorsOf(state).map(e => [e.node_id, e.draft?.revision, e.draft?.review?.digest]));
}
export function unbound(state: Parameters<typeof editorsOf>[0], bindings: Record<string, unknown> = {}) {
  return editorsOf(state).find(e => !bindings[e.node_id])?.node_id;
}
