import { Fault, componentFields } from "./document.js";
import { graphLimits } from "./solver-settings.js";
import { activeSeries, sampleColumn, seriesSummary, validateSeries } from "./inlet-series.js";

function fault(code, detail, context = {}) {
  throw Object.assign(new Fault(code, 422, detail), { context });
}
function scalar(value, id) {
  const q = typeof value === "string" && value.trim() ? Number(value) : value;
  if (!Number.isFinite(q) || q < 0) fault("INVALID_FLOW_RULE", id + " 需要非负流量 (m³/h)", { edge_id: id });
  return q;
}
export function usesFlowRules(g) {
  return g.nodes.some((n) => n.forcing !== undefined) || g.edges.some((e) => e.data?.flow_rule !== undefined);
}
export function inspectHydraulics(model, options) {
  const identity = { project_id: model.project_id, revision: model.revision };
  try {
    return { ...identity, valid: true, ...compileHydraulics(model.editor, options).report };
  } catch (err) {
    if (!(err instanceof Fault)) throw err;
    return { ...identity, valid: false, error: { code: err.code, detail: err.message, ...err.context } };
  }
}
// Solve A·q_balance = b0 + B·q_in once. A is the oriented incidence matrix on constant-volume nodes.
function eliminate(matrix, unknown, internal, vectors, width) {
  if (!unknown.length) return;
  const pivotCols = [];
  for (let col = 0; col < unknown.length; col++) {
    const row = pivotCols.length;
    const pivot = matrix.findIndex((a, i) => i >= row && Math.abs(a[col]) > 1e-12);
    if (pivot < 0) continue;
    [matrix[row], matrix[pivot]] = [matrix[pivot], matrix[row]];
    const divisor = matrix[row][col];
    for (let j = col; j < matrix[row].length; j++) matrix[row][j] /= divisor;
    for (let i = 0; i < matrix.length; i++) {
      const f = matrix[i][col];
      if (i === row || f === 0) continue;
      for (let j = col; j < matrix[i].length; j++) matrix[i][j] -= f * matrix[row][j];
    }
    pivotCols.push(col);
  }
  pivotCols.forEach((col, row) => vectors.set(unknown[col].id, matrix[row].slice(unknown.length)));
  if (pivotCols.length !== unknown.length) {
    const free = unknown.map((_, c) => c).filter((c) => !pivotCols.includes(c));
    const ambiguous = unknown.filter(
      (_, c) => free.includes(c) || free.some((j) => matrix[pivotCols.indexOf(c)][j] !== 0),
    );
    const ids = ambiguous.map((e) => e.id);
    const endpoints = new Set(ambiguous.flatMap((e) => [e.source, e.target]));
    const nodes = internal.filter((n) => endpoints.has(n.id)).map((n) => n.id);
    // A particular solution with all free variables zero still exposes contradictory balances.
    for (const col of free) vectors.set(unknown[col].id, Array(width).fill(0));
    return { node_ids: nodes, edge_ids: ids };
  }
}
/** @param {object} g @param {{hours?:number,time_h?:number}} options */
export function compileHydraulics(g, { hours, time_h = 0 } = {}) {
  const edges = g.edges.filter((e) => e.data?.kind !== "transfer");
  const internal = g.nodes.filter((n) => n.type !== "input" && n.type !== "output");
  const fixedVolume = internal.filter(n => n.volume_mode !== "variable");
  if (!edges.length || g.edges.length > graphLimits.edges || g.nodes.length > graphLimits.nodes)
    fault("INVALID_FLOW_RULE", `水力预检需要至少一条水力边，计算上限为 ${graphLimits.nodes} 个节点、${graphLimits.edges} 条边`);
  if (
    usesFlowRules(g) &&
    (edges.some((e) => e.data?.flow_from_delay || e.flow_from_delay) ||
      internal.some((n) => n.type === "hydraulic_delay"))
  )
    fault("INVALID_FLOW_RULE", "时变水力与延迟出流暂不能组合");
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const inputs = g.nodes.filter((n) => n.type === "input");
  const inlets = [];
  for (const n of g.nodes)
    if (n.forcing !== undefined) {
      if (n.type !== "input") fault("INVALID_FORCING", n.id + " 仅进水节点可带时间序列");
      validateSeries(n.forcing, componentFields(g), g.metadata?.quantity_kinds, Number(n.data.volume ?? 1));
    }
  for (const n of inputs) {
    const outgoing = edges.filter((e) => e.source === n.id),
      follows = outgoing.filter((e) => e.data?.flow_rule === "inlet");
    if (!follows.length && n.forcing === undefined) continue;
    if (follows.length !== 1 || outgoing.length !== 1)
      fault("INVALID_FLOW_RULE", n.id + " 需要一条承接全部来水的「跟随进水」边", {
        node_id: n.id,
        edge_ids: outgoing.map((e) => e.id),
      });
    const forcing = activeSeries(n.forcing, hours);
    inlets.push({
      node_id: n.id,
      flow_rate: forcing
        ? forcing.values[0][forcing.columns.indexOf("flow")]
        : scalar(follows[0].data.flow_rate, follows[0].id),
      ...(forcing ? { forcing } : {}),
    });
  }
  const duration = hours ?? Math.max(time_h, ...inlets.map((n) => n.forcing?.times_h.at(-1) ?? 0));
  if (
    !Number.isFinite(duration) ||
    duration < 0 ||
    !Number.isFinite(time_h) ||
    time_h < 0 ||
    time_h > duration
  )
    fault("INVALID_FLOW_TIME", "查询时刻必须在预检时段 [0, " + duration + "] h 内");
  const times = new Set([0, time_h, duration]);
  for (const n of inlets)
    if (n.forcing) {
      const end = n.forcing.times_h.at(-1);
      if (end < duration)
        fault("FORCING_COVERAGE", n.node_id + " 进水只覆盖到 " + end + " h，需要 " + duration + " h", {
          node_id: n.node_id,
          end_h: end,
          required_h: duration,
        });
      for (const h of n.forcing.times_h) if (h <= duration) times.add(h);
    }
  const vectors = new Map(),
    unknown = [];
  for (const e of edges) {
    const rule = e.data?.flow_rule ?? "fixed";
    if (
      !nodes.has(e.source) ||
      !nodes.has(e.target) ||
      nodes.get(e.source).type === "output" ||
      nodes.get(e.target).type === "input"
    )
      fault("INVALID_FLOW_RULE", e.id + " 的水力端点或方向无效", { edge_id: e.id });
    if (rule === "balance") {
      unknown.push(e);
      continue;
    }
    const coeff = Array(inlets.length + 1).fill(0);
    if (rule === "fixed") coeff[0] = scalar(e.data?.flow_rate, e.id);
    else {
      const idx = inlets.findIndex((n) => n.node_id === e.source);
      if (rule !== "inlet" || idx < 0)
        fault("INVALID_FLOW_RULE", e.id + " 的跟随进水边须从进水节点发出", { edge_id: e.id });
      coeff[idx + 1] = 1;
    }
    vectors.set(e.id, coeff);
  }
  const sign = (node, e) => Number(e.target === node.id) - Number(e.source === node.id);
  const matrix = fixedVolume.map((n) => {
    const right = Array(inlets.length + 1).fill(0);
    for (const e of edges)
      if (vectors.has(e.id)) {
        const s = sign(n, e);
        if (s)
          vectors.get(e.id).forEach((v, j) => {
            right[j] -= s * v;
          });
      }
    return [...unknown.map((e) => sign(n, e)), ...right];
  });
  const ambiguous = eliminate(matrix, unknown, internal, vectors, inlets.length + 1);
  const compiled = edges.map((e) => ({
    edge_id: e.id,
    rule: e.data?.flow_rule ?? "fixed",
    offset: vectors.get(e.id)[0],
    coefficients: vectors.get(e.id).slice(1),
  }));
  const flows = edges.map((e, i) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    rule: compiled[i].rule,
    min: Infinity,
    max: -Infinity,
  }));
  const indices = new Map(fixedVolume.map((n, i) => [n.id, i]));
  const endpoints = edges.map((e) => [indices.get(e.source), indices.get(e.target)]);
  const seriesCols = inlets.map((n) => n.forcing?.columns.indexOf("flow"));
  let maxResidual = 0;
  for (const h of [...times].sort((a, b) => a - b)) {
    const qin = inlets.map((n, j) => (n.forcing ? sampleColumn(n.forcing, seriesCols[j], h) : n.flow_rate));
    const net = new Float64Array(fixedVolume.length),
      totals = new Float64Array(fixedVolume.length);
    for (let i = 0; i < compiled.length; i++) {
      const edge = compiled[i],
        result = flows[i];
      const q = edge.coefficients.reduce((v, b, j) => v + b * qin[j], edge.offset);
      if (!Number.isFinite(q) || (!ambiguous && q < 0))
        fault("NEGATIVE_FLOW", edge.edge_id + " 在 " + h + " h 得到无效流量 " + q + " m³/h", {
          edge_id: edge.edge_id,
          time_h: h,
          flow_rate: q,
        });
      if (h === 0) result.first = q;
      if (h === duration) result.last = q;
      if (h === time_h) result.flow_rate = q;
      result.min = Math.min(result.min, q);
      result.max = Math.max(result.max, q);
      const [src, dst] = endpoints[i];
      if (src !== undefined) net[src] -= q;
      if (dst !== undefined) {
        net[dst] += q;
        totals[dst] += q;
      }
    }
    for (let i = 0; i < net.length; i++) {
      const residual = Math.abs(net[i]),
        id = fixedVolume[i].id;
      maxResidual = Math.max(maxResidual, residual);
      if (residual > 1e-9 * Math.max(1, totals[i]))
        fault("INCONSISTENT_FLOW", id + " 在 " + h + " h 进出流量相差 " + net[i] + " m³/h", {
          node_id: id,
          time_h: h,
          residual: net[i],
          edge_ids: edges.filter((e) => e.source === id || e.target === id).map((e) => e.id),
        });
    }
  }
  if (ambiguous)
    fault(
      "UNDERDETERMINED_FLOW",
      "水量欠定，请为独立支路指定固定流量 · " + ambiguous.edge_ids.join("、"),
      ambiguous,
    );
  const counts = Object.fromEntries(
    ["fixed", "inlet", "balance"].map((k) => [k, compiled.filter((e) => e.rule === k).length]),
  );
  return {
    hydraulics: { inlets, edges: compiled },
    report: {
      hours: duration,
      time_h,
      unit: "m³/h",
      checked_times: times.size,
      counts,
      max_residual: maxResidual,
      inlets: inlets.map((n) => ({
        node_id: n.node_id,
        flow_rate: n.flow_rate,
        ...(n.forcing ? { series: seriesSummary(n.forcing) } : {}),
      })),
      flows,
    },
  };
}
