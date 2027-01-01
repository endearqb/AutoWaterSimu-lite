// One base run A against up to five ordered comparison runs. Each comparison is checked and
// aligned with A on its own: a run that cannot be compared, or whose source is gone, is reported
// in `comparisons` with the reason while the others still read. Values always come from saved
// points matched one-to-one in the common window of A and that run; outside it the cell says
// whether the comparison ended earlier or started later.
import { intensive, displayValue } from "../shared/intensive.js";
import { Fault } from "./projects.js";
import {
  invalid,
  selection,
  metricDefinition,
  comparable,
  comparableFrame,
  aligned,
  frameRange,
  frameAlignment,
  measure,
  inputDiff,
  catalogRows,
  concentrationUnit,
  frozenMeasure,
  transferRateUnit,
  tolerance,
  finite,
} from "./result-metrics.js";

export const maxComparisons = 5;
export const multiModes = ["catalog", "frame", "point", "rows", "curve", "inputs", "sankey"];

export function validateMulti(q, uuid) {
  const ids = q.compare_run_ids;
  if (ids === undefined) {
    if (q.compare_hashes !== undefined) invalid("compare_hashes 需要 compare_run_ids");
    return;
  }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > maxComparisons || ids.some((id) => typeof id !== "string" || !uuid.test(id)))
    invalid("compare_run_ids 需为 1–" + maxComparisons + " 个运行 ID");
  if (new Set(ids).size !== ids.length) invalid("compare_run_ids 不能重复");
  if (q.compare_run_id !== undefined || q.compare_hash !== undefined)
    invalid("compare_run_ids 不与 compare_run_id、compare_hash 同用");
  if (q.compare_hashes !== undefined &&
    (!Array.isArray(q.compare_hashes) || q.compare_hashes.length !== ids.length || q.compare_hashes.some((h) => typeof h !== "string")))
    invalid("compare_hashes 需与 compare_run_ids 一一对应");
  if (!multiModes.includes(q.mode)) invalid(q.mode + " 只支持单个运行或一对运行；多组对照可用 " + multiModes.join("、"));
}

/** Load each comparison; a missing, failed or changed source becomes an unavailable column. */
export function loadComparisons(q, load) {
  return q.compare_run_ids.map((run_id, k) => {
    try {
      return { run_id, data: load(run_id, q.compare_hashes?.[k]) };
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      return { run_id, status: "unavailable", code: e.code, reason: e.message || e.code };
    }
  });
}

/** Saved points of A matched to those of one comparison inside [from, to], or none if they do not overlap. */
function matchOf(a, d, from, to) {
  const at = a.series.timestamps,
    bt = d.series.timestamps;
  const lo = Math.max(from ?? 0, at[0], bt[0]),
    hi = Math.min(to ?? Infinity, at.at(-1), bt.at(-1));
  if (lo > hi + tolerance) return new Map();
  return from === undefined && to === undefined ? frameAlignment(a, d) : new Map(aligned(a, d, from, to));
}

/** Check one comparison against A; Faults become a per-column reason, anything else is a bug. */
function column(c, check) {
  if (c.status) return c;
  try {
    return { ...c, status: "ok", ...check(c.data) };
  } catch (e) {
    if (!(e instanceof Fault)) throw e;
    return { run_id: c.run_id, status: "not_comparable", code: e.code, reason: e.message || e.code };
  }
}

function outside(c, t) {
  const ts = c.data.series.timestamps;
  return { status: t > ts.at(-1) + tolerance ? "ended" : t < ts[0] - tolerance ? "not_started" : "no_point" };
}

const summary = (c) =>
  c.status === "ok"
    ? { run_id: c.run_id, status: "ok", start_h: c.data.series.timestamps[0], end_h: c.data.series.timestamps.at(-1), window_points: c.match.size }
    : { run_id: c.run_id, status: c.status, code: c.code, reason: c.reason };

export function source(c, describe) {
  return c.data ? describe(c.data) : { run_id: c.run_id, unavailable: c.reason };
}

export function multiResult(a, list, q, base, respond) {
  if (q.mode === "catalog") {
    base.comparisons = list.map((c) => (c.status ? summary(c) : { run_id: c.run_id, status: "ok" }));
    return respond(catalogRows(a));
  }
  if (q.mode === "inputs") {
    base.comparisons = list.map((c) => (c.status ? summary(c) : { run_id: c.run_id, status: "ok" }));
    return respond(list.flatMap((c) => (c.data ? inputDiff(a, c.data).map((r) => ({ compare_run_id: c.run_id, ...r })) : [])));
  }
  if (q.mode === "frame") return frame(a, list, q, base, respond);
  const sa = selection(a, q);
  const cols = list.map((c) =>
    column(c, (d) => {
      const sel = selection(d, { ...q, component: sa.component, object_id: q.object_id ?? sa.object_id }, true);
      comparable(a, d, sa, sel);
      return { sel, match: matchOf(a, d, q.from_h, q.to_h) };
    }),
  );
  base.selection = { ...metricDefinition(a, sa), metric: sa.metric, component: sa.component, object_id: sa.object_id, unit: sa.unit, from_h: q.from_h ?? null, to_h: q.to_h ?? null };
  base.comparisons = cols.map(summary);
  const at = a.series.timestamps;
  const matches = aligned(a, null, q.from_h, q.to_h).map(([i]) => i);
  base.window_points = matches.length;
  const row = (i) => {
    const va = measure(a, sa, i);
    return {
      index: i,
      time_h: at[i],
      a: va,
      ...(va === null && { a_reason: "ZERO_FLOW" }),
      groups: cols.map((c) => {
        if (c.status !== "ok") return null;
        const j = c.match.get(i);
        if (j === undefined) return outside(c, at[i]);
        const v = measure(c.data, c.sel, j),
          delta = va === null || v === null ? null : finite(v - va);
        const percent = sa.unit==="°C" || delta === null || va === 0 ? null : finite((delta / va) * 100);
        return {
          index: j,
          time_h: c.data.series.timestamps[j],
          value: v,
          ...(v === null && { value_reason: "ZERO_FLOW" }),
          delta,
          percent,
          ...(percent === null && { percent_reason: sa.unit==="°C" ? "AFFINE_UNIT" : delta === null ? "UNDEFINED_VALUE" : "ZERO_BASELINE" }),
        };
      }),
    };
  };
  if (q.mode === "point") {
    const found = matches.filter((i) => (q.index !== undefined ? i === q.index : Math.abs(at[i] - q.time_h) <= tolerance));
    if (found.length !== 1) throw new Fault("POINT_NOT_FOUND", 422, "所选窗口中没有唯一匹配的原始保存点");
    return respond([row(found[0])]);
  }
  if (q.mode === "rows") return respond(matches.map(row));
  // Curve: evenly spaced points plus each comparison's first and last matched point, so a short
  // run's line stops exactly where its saved points stop. Cells keep only the saved point and its
  // value, and fewer points are taken as groups are added, so one page stays under the byte limit.
  const ok = cols.filter((c) => c.status === "ok").length;
  const count = Math.min(Math.floor(480 / (1 + ok)), 120, matches.length);
  const picks = new Set(Array.from({ length: count }, (_, k) => matches[count === 1 ? 0 : Math.round((k * (matches.length - 1)) / (count - 1))]));
  for (const c of cols)
    if (c.status === "ok" && c.match.size) {
      const own = [...c.match.keys()];
      picks.add(own[0]);
      picks.add(own.at(-1));
    }
  const brief = (r) => ({
    ...r,
    groups: r.groups.map((g) => (g && "value" in g ? { index: g.index, value: g.value } : g)),
  });
  return respond([...picks].sort((x, y) => x - y).map((i) => brief(row(i))));
}

function frame(a, list, q, base, respond) {
  const p = a.job.payload,
    component = q.component ?? p.component_schema.components[0];
  if (!p.component_schema.components.includes(component)) invalid("冻结工况中缺少组分 " + component);
  const cols = list.map((c) =>
    column(c, (d) => {
      comparableFrame(a, d, component);
      return { match: matchOf(a, d) };
    }),
  );
  const native = frozenMeasure(p,component), factor = native?.reportFactor ?? 1;
  const ts = a.series.timestamps;
  let i = q.index;
  if (i === undefined) {
    i = 0;
    for (let k = 1; k < ts.length; k++) if (Math.abs(ts[k] - q.time_h) < Math.abs(ts[i] - q.time_h)) i = k;
  }
  if (i >= ts.length) throw new Fault("POINT_NOT_FOUND", 422, "保存点超出此运行的时间轴");
  const at = cols.map((c) => (c.status === "ok" ? c.match.get(i) : undefined));
  const pick = (values, k, scale = 1) => (values && Number.isFinite(values[k]) ? values[k] / scale : null);
  const outletAt = (d, id, k) => {
    try {
      const v = measure(d, selection(d, { metric: "effluent", object_id: id, component }), k);
      return Number.isFinite(v) ? v : null;
    } catch (e) {
      if (e instanceof Fault) return null;
      throw e;
    }
  };
  const each = (get) => ({ a: get(a, i), groups: cols.map((c, k) => (at[k] === undefined ? null : get(c.data, at[k]))) });
  const rows = [
    ...p.nodes.map((n) => ({
      kind: "node",
      id: n.node_id,
      ...each(n.is_outlet && p.edges.some((e) => e.target_node_id === n.node_id)
        ? (d, k) => outletAt(d, n.node_id, k)
        : (d, k) => displayValue(d.job.payload.component_schema,component,pick(d.series.node_data[n.node_id]?.[component], k, factor))),
    })),
    ...p.edges.map((e) => ({ kind: "edge", id: e.edge_id, ...each((d, k) => pick(d.series.edge_data[e.edge_id]?.flow_rate, k)) })),
    ...(p.formula_transfers ?? []).flatMap((g) =>
      Object.hasOwn(g.flux_g_h, component)
        ? g.edges.map((e) => ({ kind: "transfer", id: e.edge_id, ...each((d, k) => pick(d.series.transfer_data?.[e.edge_id]?.[component], k, factor)) }))
        : [],
    ),
  ];
  base.comparisons = cols.map(summary);
  base.frame = {
    index: i,
    groups: cols.map((c, k) =>
      c.status !== "ok"
        ? { status: c.status, reason: c.reason }
        : at[k] === undefined
          ? outside(c, ts[i])
          : { status: "ok", index: at[k], time_h: c.data.series.timestamps[at[k]] },
    ),
    time_h: ts[i],
    count: ts.length,
    start_h: ts[0],
    end_h: ts.at(-1),
    component,
    ...(native && {quantity_kind:native.kind}),
    ...(intensive(p.component_schema,component) && {quantity_class:"intensive"}),
    unit: native ? native.display + "/m³" : concentrationUnit(p, component),
    flow_unit: "m³/h",
    transfer_unit: native ? native.display + "/h" : transferRateUnit(p,component),
    range: frameRange([a, ...cols.filter(c => c.status === "ok").map(c => c.data)], component, factor),
  };
  return respond(rows);
}
