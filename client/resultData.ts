// Result queries for the result canvas. Every number shown comes from a run-result, run-mass, run-sankey or
// run-weather reply; nothing is interpolated on the client.
import { useEffect, useRef, useState } from "react";

export type Request = (op: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export type Run = { run_id: string; case_id?: string; sim_batch_id?:string; created_at: string; status: string; revision: number; compute_revision?: number; benchmark?: string };
export type Source = { run_id: string; sha256: string; unavailable?: string; model_family?: string; steady_evaluation?: boolean; weather_evaluation?: "dry"|"rain"|"storm"; transport_audit?: boolean; model_id?: string; revision?: number };
export type Citation = {
  run_id: string;
  model_id: string;
  compare_run_id?: string;
  metric?: string;
  object_id?: string;
  component?: string;
  index?: number;
  expected_hash?: string;
  compare_hash?: string;
  /** Up to five comparison runs in letter order B–F, with their artifact digests. */
  compare_run_ids?: string[];
  compare_hashes?: string[];
};
/** A is the base run; B–F are comparisons, each keeping its letter while the others change. */
export const letters = ["A", "B", "C", "D", "E", "F"] as const;
export type Letter = (typeof letters)[number];
export type Group = { letter: Letter; run_id: string };
/** How one comparison run stands against A for a query. */
export type Comparison = {
  run_id: string;
  status: "ok" | "not_comparable" | "unavailable";
  code?: string;
  reason?: string;
  start_h?: number;
  end_h?: number;
};
/** One comparison at one saved point of A: its own matched point, or why it has none. */
export type Cell =
  | {
      index: number;
      time_h?: number;
      value: number | null;
      value_reason?: string;
      delta?: number | null;
      percent?: number | null;
      percent_reason?: string;
    }
  | { status: "ended" | "not_started" | "no_point" }
  | null;
export type GroupRow = { index: number; time_h: number; a: number | null; a_reason?: string; groups: Cell[] };
export type FrameGroup = { status: "ok"; index: number; time_h: number } | { status: string; reason?: string };
export type FrameRow = { kind: "node" | "edge" | "transfer"; id: string; a: number | null; b?: number | null; groups?: (number | null)[] };
export type FrameInfo = {
  index: number;
  b_index?: number;
  time_h: number;
  count: number;
  start_h: number;
  end_h: number;
  component: string;
  unit: string;
  flow_unit: string;
  transfer_unit: string;
  quantity_class?: "intensive";
  quantity_kind?:import("./QuantityKinds").QuantityKind;
  range: { lo: number; hi: number; positive_lo: number | null } | null;
  groups?: FrameGroup[];
};
export type Paged<R> = { rows: R[]; sources: Source[]; truncated?: boolean; next_cursor?: string; total_rows?: number; comparisons?: Comparison[] };
export type Frame = Paged<FrameRow> & { frame: FrameInfo };
export type CurveRow = {
  index: number;
  time_h: number;
  a: number | null;
  b?: number | null;
  delta?: number | null;
  a_gap_before?: boolean;
  b_gap_before?: boolean;
};
export type Selection = { formula?: string; label?: string; metric: string; component: string; object_id: string | null; unit: string };
export type Curve = Paged<CurveRow> & { selection: Selection };
export type GroupCurve = Paged<GroupRow> & { selection: Selection; comparisons: Comparison[] };
export const cellValue = (c: Cell) => (c && "value" in c ? c.value : null);
export type CatalogRow = { kind: string; id: string; quantity_class?: "intensive"; label?: string; components?: string[] };

/** Drop empty values so that query keys and host validation see only chosen fields. */
export const query = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));

type State<T> = { key: string; scope?: string; value?: T; error?: string };
/**
 * One host query. `keep` holds the previous reply on screen while the next one loads, so the
 * canvas does not flash while scrubbing; the previous reply is never shown for an error.
 */
export function useQuery<T>(request: Request, op: string, args: Record<string, unknown> | null, opts: { allPages?: boolean; keep?: boolean; serialScope?: string; verification?: number } = {}) {
  const key = args === null ? "" : JSON.stringify([op, args, opts.verification]);
  const fn = useRef(request);
  fn.current = request;
  const [state, set] = useState<State<T>>({ key: "" });
  const lane = useRef<{ active?: AbortController; next?: () => Promise<void> }>({});
  const { allPages = false, keep = false, serialScope } = opts;
  useEffect(() => {
    const queue = lane.current;
    return () => { queue.next = undefined; queue.active?.abort(); };
  }, [serialScope]);
  useEffect(() => {
    if (!key) return;
    const queue = lane.current;
    const c = new AbortController();
    let stale = false;
    const [o, a] = JSON.parse(key) as [string, Record<string, unknown>];
    const read = async () => {
      if (serialScope !== undefined) queue.active = c;
      try {
        const value = (await fn.current(o, a, c.signal)) as Paged<unknown>;
        if (allPages && value?.truncated) {
          let cursor = value.next_cursor;
          while (cursor && !stale && !c.signal.aborted) {
            const next = (await fn.current(o, { ...a, cursor }, c.signal)) as Paged<unknown>;
            value.rows.push(...next.rows);
            cursor = next.next_cursor;
          }
          value.truncated = false;
        }
        if (!stale && !c.signal.aborted) set({ key, scope:serialScope, value:value as T });
      } catch (err) {
        if (!stale && !c.signal.aborted) set({ key, scope:serialScope, error:err instanceof Error ? err.message : String(err) });
      } finally {
        if (queue.active === c) {
          queue.active = undefined;
          const next = queue.next;
          queue.next = undefined;
          if (next) void next();
        }
      }
    };
    if (serialScope !== undefined && queue.active) queue.next = read;
    else void read();
    return () => {
      stale = true;
      if (queue.next === read) queue.next = undefined;
      c.abort();
    };
  }, [key, allPages, serialScope]);
  const current = state.key === key && state.scope === serialScope;
  return {
    value: current || (key && keep && serialScope !== undefined && !state.error && state.scope === serialScope) ? state.value : undefined,
    error: current ? state.error : undefined,
    loading: !!key && !current,
  };
}

/** Several queries of one kind at once, e.g. one curve per clarifier layer. */
export function useQueries<T>(request: Request, op: string, list: Record<string, unknown>[] | null) {
  const key = list === null ? "" : JSON.stringify([op, list]);
  const fn = useRef(request);
  fn.current = request;
  const [state, set] = useState<State<T[]>>({ key: "" });
  useEffect(() => {
    if (!key) return;
    const c = new AbortController();
    const [o, l] = JSON.parse(key) as [string, Record<string, unknown>[]];
    Promise.all(l.map((a) => fn.current(o, a, c.signal) as Promise<T>)).then(
      (value) => !c.signal.aborted && set({ key, value }),
      (err: unknown) => !c.signal.aborted && set({ key, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => c.abort();
  }, [key]);
  return state.key === key ? state : { key, value: undefined, error: undefined };
}

/** Node and edge IDs named by frozen-input differences such as `/nodes/<id>/volume`. */
export function changedObjects(fields: string[]) {
  const nodes = new Set<string>(),
    edges = new Set<string>();
  const unescape = (s: string) => s.replaceAll("~1", "/").replaceAll("~0", "~");
  for (const f of fields) {
    const m = /^\/(nodes|edges)\/([^/]+)/.exec(f);
    if (m) (m[1] === "nodes" ? nodes : edges).add(unescape(m[2]));
  }
  return { nodes, edges };
}
