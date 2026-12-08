import { weatherOf } from "../shared/bsm1-weather.js";
import { isDeepStrictEqual } from "node:util";
import benchmark from "../lib/bsm1-steady.json" with { type: "json" };
import { Fault, components } from "../shared/document.js";
import { alkalinityUnit, bsm1ConcentrationUnit } from "../shared/bsm1-units.js";
export { alkalinityUnit, bsm1ConcentrationUnit };

export const { plant, reference, case_sha256, reference_sha256 } = benchmark;
const nodes = new Map(plant.nodes.map(n => [n.node_id, n]));
const hydraulic = new Map(plant.edges.map(e => [e.edge_id, e]));
const [settler] = plant.formula_transfers;
const settling = new Map(settler.edges.map(e => [e.edge_id, e]));

export function validateBsm1(graph) {
  const fail = detail => { throw new Fault("INVALID_BSM1", 422, detail); };
  if (graph.metadata.case_sha256 !== case_sha256) fail("五池模板的参考算例版本不匹配");
  if (!isDeepStrictEqual(components(graph), plant.component_schema.components))
    fail("标准 BSM1 需要原有的 13 个组分和计量基准");
  if (graph.nodes.length !== nodes.size || graph.nodes.some(n => nodes.get(n.id)?.node_type !== n.type))
    fail("请保留标准五池、十层二沉池、进水和两个排口");
  if (graph.nodes.some(n => n.volume_mode === "variable")) fail("标准 BSM1 模板使用恒容池");
  if (graph.edges.length !== hydraulic.size + settling.size) fail("标准 BSM1 需要 19 条水力边和 9 条层间传质边");
  if (!isDeepStrictEqual(Object.keys(graph.metadata.transfer_groups ?? {}), ["takacs"])) fail("标准二沉池需要 Takács 传质组");
  if (!isDeepStrictEqual(Object.keys(graph.metadata.transfer_groups.takacs?.flux_g_h ?? {}).sort(), Object.keys(settler.flux_g_h).sort()))
    fail("Takács 沉降需要六个颗粒组分的质量通量");
  for (const e of graph.edges) {
    const original = (e.data?.kind === "transfer" ? settling : hydraulic).get(e.id);
    if (!original || (e.data?.kind === "transfer" && e.data.group !== "takacs") ||
        e.source !== original.source_node_id || e.target !== original.target_node_id)
      fail(e.id + " 与标准 BSM1 的边类型或端点不符");
  }
}

export function bsm1Kinetics(id) {
  const { udm_processes, udm_parameter_values, udm_definitions } = nodes.get(id);
  return structuredClone({ udm_processes, udm_parameter_values, udm_definitions });
}

export function hasIdentityTransform(edge) {
  return Object.values(edge.concentration_transform ?? {}).every(({a = 1, b = 0}) => a === 1 && b === 0);
}

export function bsm1Metadata(payload) {
  const [{ edges, group_id, ...definition }] = payload.formula_transfers;
  const { edges: originalEdges, ...originalDefinition } = settler;
  const canonical = payload.nodes.every(n => {
    const original = nodes.get(n.node_id);
    return original.initial_volume === n.initial_volume && isDeepStrictEqual(original.initial_concentrations, n.initial_concentrations);
  }) && payload.edges.every(e => hydraulic.get(e.edge_id).flow_rate === e.flow_rate && hasIdentityTransform(e))
    && group_id === "takacs" && isDeepStrictEqual(definition, originalDefinition)
    && edges.length === originalEdges.length && edges.every(e => isDeepStrictEqual(e.parameters, settling.get(e.edge_id)?.parameters));
  return { benchmark: "bsm1_open_steady", case_sha256, reference_sha256, reference, standard_inputs: canonical };
}

export const isBsm1 = payload => payload.metadata?.benchmark === "bsm1_open_steady" || !!weatherOf(payload.metadata?.benchmark);


const solids = ["X_I", "X_S", "X_BH", "X_BA", "X_P"];

export function bsm1Comparison({ job, series }, roles = {}, metadata = job.payload.metadata) {
  const { nodes, edges, component_schema } = job.payload;
  const index = series.timestamps.length - 1, time_h = series.timestamps[index];
  const streams = {
    effluent: edges.filter(e => e.source_node_id === (roles.L1 ?? "L1")),
    underflow: edges.filter(e => e.source_node_id === (roles.L10 ?? "L10")),
  };
  const rows = [];
  function compare(location, node, metric, target) {
    node = roles[node] ?? node;
    const stream = streams[location];
    const concentration = key => {
      const source = series.node_data[node][key][index];
      if (!stream) return source;
      let flow = 0, load = 0;
      for (const e of stream) {
        const q = series.edge_data[e.edge_id].flow_rate[index];
        const {a = 1, b = 0} = e.concentration_transform?.[key] ?? {};
        load += q * (a * source + b);
        flow += q;
      }
      return flow > 0 ? load / flow : NaN;
    };
    const value = metric === "TSS" ? 0.75 * solids.reduce((n, k) => n + concentration(k), 0) : concentration(metric);
    const limit = 1e-6 + 1e-3 * Math.abs(target);
    rows.push({ location, node, metric, value:Number.isFinite(value) ? value : null, reference: target, limit, passed: Math.abs(value - target) <= limit,
      unit: bsm1ConcentrationUnit(metric) });
  }
  for (const [location, targets] of Object.entries(metadata.reference.concentrations)) {
    const node = ({ effluent: "L1", underflow: "L10" })[location] ?? location;
    for (const [k, target] of Object.entries(targets)) compare(location, node, k, target);
  }
  metadata.reference.layer_tss_top_down.forEach((target, i) => compare("L" + (i + 1), "L" + (i + 1), "TSS", target));
  const first = series.timestamps.findIndex(t => t >= time_h - 24);
  let maxDrift = 0, worst = null;
  for (const node of nodes.filter(n => !n.is_inlet && !n.is_outlet)) {
    for (const k of component_schema.components) {
      const values = series.node_data[node.node_id][k];
      const limit = 1e-7 + 1e-4 * Math.abs(values[index]);
      for (let i = first; i < index; i++) {
        const change = Math.abs(values[i] - values[index]), fraction = change / limit;
        if (fraction > maxDrift || !worst) {
          maxDrift = fraction;
          worst = { node: node.node_id, component: k, time_h: series.timestamps[i], absolute_change: change,
            allowed_change: limit, unit: bsm1ConcentrationUnit(k) };
        }
      }
    }
  }
  const matched = rows.filter(r => r.passed).length, stable = time_h >= 24 && maxDrift <= 1;
  return { rows, benchmark: { index, time_h, points: index + 1, matched, total: rows.length,
    standard_inputs: metadata.standard_inputs, stable, max_drift_fraction: maxDrift,
    drift: time_h >= 24 ? { window_h: 24, max_percent_of_tolerance: 100 * maxDrift, ...worst } : null,
    passed: metadata.standard_inputs && time_h === 2400 && matched === 108 && stable,
    reference_sha256: metadata.reference_sha256, source: metadata.reference.source } };
}
