// UDM reactor models as the workbench sees them: the host's per-reactor editor state, the
// unsaved local edit, and the status both the canvas node and the config sheet show.

export type UdmComponent = { name: string; canonical: string; unit: string; basis: string };
export type UdmParameter = { name: string; unit: string; default_value: number | null; override?: number | null; source: string };
export type UdmProcess = { name: string; rate_expr: string; stoich?: Record<string, number | null>;
  rate_unit?: string; stoich_expr?: Record<string, string | number> };
export type Candidate = {
  schema_version?: "udm_draft.v2";
  time_conversion?: "compile_to_hours" | "explicit_in_rate";
  definitions?: {name: string; expr: string; unit: string}[];
  name: string;
  description?: string;
  conserve_mass?: boolean;
  components: UdmComponent[];
  parameters: UdmParameter[];
  processes: UdmProcess[];
};
export type Issue = { field: string; message: string };
export type UdmDraft = {
  revision: number;
  base_revision: number;
  author: string;
  needs_recheck?: boolean;
  discarded?: boolean;
  dependency_changes?: {field:string; before:unknown; after:unknown}[];
  candidate: Candidate;
  agent_candidate?: Candidate | null;
  review?: { digest: string; definition_hash?: string; issues: Issue[] } | null;
};
export type UdmEditor = {
  node_id: string;
  node_label?: string;
  initial?: Record<string, unknown>;
  keys?: string[];
  candidate?: Candidate;
  applied?: Candidate | null;
  draft?: UdmDraft | null;
  error?: string;
};
export type UdmBinding = { model_id: string; version: number; hash: string; applied_digest?: string };
export type BindingReview = UdmBinding & { node_id:string; name:string;
  variable_bindings:{local_var:string; canonical_var:string}[]; parameter_overrides:Record<string,number>; parameter_units:Record<string,string> };
export type UdmVersion = { model_id: string; version: number; hash: string; definition: Candidate };
export type UdmWorkspace = {
  bindings?: Record<string, UdmBinding>;
  versions?: UdmVersion[];
  receipt?: { digest: string; node_id?: string };
};
/** Edits made in the sheet but not yet saved as a draft, kept while the reactor is deselected. */
export type UdmLocal = {
  candidate: Candidate | null;
  /** Draft and project revisions the edit started from; a change to either is a conflict. */
  origin: { draft: number; project: number } | null;
  /** The draft revision the user asked to review; the review shows only for that revision. */
  reviewRevision: number | null;
};
export type Tone = "ok" | "warn" | "err" | "info" | "todo";

export const emptyLocal: UdmLocal = { candidate: null, origin: null, reviewRevision: null };

export function reactorState(
  editor: UdmEditor,
  local: UdmLocal,
  model: { revision: number; udm_workspace?: UdmWorkspace },
) {
  const draft = editor.draft ?? null;
  const server = draft?.candidate ?? editor.candidate ?? null;
  const revision = draft?.revision ?? 0;
  const dirty = local.candidate !== null;
  const candidate = local.candidate ?? server;
  const active = model.udm_workspace?.bindings?.[editor.node_id];
  const review = draft?.review ?? null;
  const applied = (!!active && !!draft?.discarded) || (!!review && (active?.applied_digest ?? model.udm_workspace?.receipt?.digest) === review.digest);
  const conflicted =
    dirty && !!local.origin && (local.origin.draft !== revision || local.origin.project !== model.revision);
  const stale = !!draft && !!draft.needs_recheck && !applied;
  const issues = dirty || applied ? [] : review?.issues ?? [];
  const reviewing = !dirty && !stale && !!review && !issues.length && !applied && local.reviewRevision === revision;
  // A reactor whose bound model is unchanged since it was applied is ready to run.
  const ready = !!active && !dirty && (applied || !draft);
  let status: { label: string; tone: Tone };
  if (conflicted || stale) status = { label: "需重新核对", tone: "err" };
  else if (dirty) status = { label: "未保存", tone: "warn" };
  else if (issues.length) status = { label: issues.length + " 处需修正", tone: "err" };
  else if (reviewing) status = { label: "审阅中", tone: "info" };
  else if (ready && active) status = { label: "v" + active.version, tone: "ok" };
  else if (draft) status = { label: draft.author === "agent" ? "Agent 草稿" : "草稿 " + revision, tone: "warn" };
  else status = { label: "待配置", tone: "todo" };
  return { draft, server, revision, dirty, candidate, active, review, applied, conflicted, stale, issues, reviewing, ready, status };
}

const num = (v: unknown) => (v == null || v === "" ? 0 : Number(v));
export const signOf = (v: unknown): "+" | "-" | "expr" | "" => {
  const n = num(v);
  if (typeof v === "string" && v.trim() && !Number.isFinite(n)) return "expr";
  return !Number.isFinite(n) || n === 0 ? "" : n > 0 ? "+" : "-";
};
/** Sum of a process row's coefficients, rounded so 1 − 0.9 − 0.1 reads as zero. */
export const rowSum = (p: UdmProcess) =>
  Math.round(Object.values(p.stoich ?? {}).reduce<number>((a, v) => a + (Number.isFinite(num(v)) ? num(v) : 0), 0) * 1e9) / 1e9;

export const coefficient = (p: UdmProcess | undefined, name: string) => p?.stoich_expr?.[name] ?? p?.stoich?.[name] ?? 0;

/** Signs of the Petersen matrix, process rows by variable columns, for the node thumbnail. */
export function matrixSigns(c: Candidate | null) {
  if (!c?.processes.length) return [];
  return c.processes.map((p) => c.components.map((v) => signOf(coefficient(p, v.name))));
}

const symbol = /[A-Za-z_][A-Za-z0-9_]*/g;
export const symbolsOf = (expr: string) => new Set(expr.match(symbol) ?? []);
export const renameSymbol = (expr: string, from: string, to: string) => expr.replace(symbol, (t) => (t === from ? to : t));

const fieldLabels: Record<string, string> = {
  name: "名称",
  description: "业务机理与假设",
  conserve_mass: "同一质量基准守恒",
  canonical: "项目组分",
  basis: "计量基准",
  unit: "单位",
  override: "本池覆盖",
  default_value: "定义值",
  rate_expr: "速率",
  source: "来源",
  stoich: "计量系数",
  stoich_expr: "计量系数", rate_unit: "速率单位", expr: "表达式", time_conversion: "时间换算",
};
/** A readable name for a candidate field path such as `processes.1.stoich.S`. */
export function fieldName(path: string, c?: Candidate | null) {
  const [group, index, key, sub] = path.split(".");
  const groups: Record<string, string> = { components: "变量", parameters: "参数", processes: "过程", definitions:"中间量" };
  if (!groups[group]) return fieldLabels[group] || group;
  const row = index == null ? undefined : (c?.[group as "components"]?.[Number(index)] as { name?: string } | undefined);
  const who = row?.name || groups[group] + " " + (Number(index) + 1);
  if (group === "components" && key === "unit") return who + " · 局部单位";
  return [who, ["stoich","stoich_expr"].includes(key) ? (sub ? sub + " 系数" : "计量系数") : key && (fieldLabels[key] || key)].filter(Boolean).join(" · ");
}
export function issueMessage(issue: Issue) {
  const unknown = /^Undefined symbol:\s*(.+)$/i.exec(issue.message);
  return unknown ? `未定义符号「${unknown[1]}」` : issue.message;
}
/** The sheet tab that holds a field. */
export function tabOf(field: string): "matrix" | "params" | "vars" | "about" {
  if (field.startsWith("parameters")) return "params";
  if (field.startsWith("components")) return "vars";
  if (field === "name" || field === "description") return "about";
  return "matrix";
}

export type Change = { field: string; old: unknown; value: unknown };
export function difference(before: unknown, after: unknown): Change[] {
  const lines: Change[] = [];
  function inspect(a: unknown, b: unknown, key: string) {
    if (Object.is(a, b) || (a == null && b == null)) return;
    if ((a == null || typeof a === "object") && (b == null || typeof b === "object") && (a || b)) {
      const x = (a ?? {}) as Record<string, unknown>,
        y = (b ?? {}) as Record<string, unknown>;
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) inspect(x[k], y[k], key ? key + "." + k : k);
    } else lines.push({ field: key, old: a, value: b });
  }
  inspect(before, after, "");
  return lines;
}
