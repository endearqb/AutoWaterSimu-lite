
export type BatchItem = {
  kind: "simulation_batch";
  sim_batch_id: string;
  name: string;
  revision: number;
  state: string;
  created_at: string;
  counts: Record<string, number>;
  total: number;
  terminal: boolean;
  accepted: boolean;
  /** Rows covered so far while the table is being checked. */
  checked_rows?: number;
  sequence?: number;
  elapsed_ms?: number;
  /** Absent until the first row has ended. */
  remaining_ms?: number;
  current_case_id?:string;
  error?:string;
};

export const historyId = (r: { run_id: string } | BatchItem) => "run_id" in r ? r.run_id : r.sim_batch_id;
// The newest 20 groups or the 20 before either kind of identifier.
export type RunPage<T> = { runs: T[]; total: number };

/**
 * New runs can push rows off the first page. Keep the tail only when the overlap matches the
 * increase in total. A gap or a record that became unreadable invalidates the cached pages.
 */
export function mergeLatest<T extends { run_id: string } | BatchItem>(latest: RunPage<T>, held: RunPage<T>): T[] {
  const added = latest.total - held.total;
  if (added < 0 || added >= latest.runs.length) return latest.runs;
  const overlap = latest.runs.slice(added);
  if (overlap.some((r, i) => !held.runs[i] || historyId(r) !== historyId(held.runs[i]))) return latest.runs;
  return [...latest.runs, ...held.runs.slice(overlap.length)];
}
