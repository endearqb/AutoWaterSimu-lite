import { savedPoint } from "./checkpoint.js";
import branches from "../lib/bsm1-branches.json" with { type: "json" };
import { weatherOf } from "../shared/bsm1-weather.js";
import dry from "../lib/bsm1-dry.json" with { type: "json" };
import { Fault } from "../shared/document.js";
import { bsm1Comparison, case_sha256 } from "./bsm1.js";

export function canBranchFromDry(source) {
  const m = source.job.payload.metadata;
  return m?.benchmark === "bsm1_open_dry" && m.standard_inputs === true && m.case_sha256 === case_sha256 &&
    m.seed?.time_h === 2400 && m.forcing_sha256 === dry.forcing_sha256 && weatherComparison(source).benchmark.passed;
}

export function prepareWeather(payload, source, projectId, weather = "dry") {
  const { job, record, series } = source;
  if (weather !== "dry" && !Object.hasOwn(branches, weather))
    throw new Fault("INVALID_INPUT", 422, "未知的 BSM1 天气工况");
  const steady = weather === "dry";
  if (payload.metadata?.benchmark !== "bsm1_open_steady" || !payload.metadata.standard_inputs ||
      record.model_id !== projectId || job.payload.metadata?.case_sha256 !== case_sha256 ||
      !(steady ? job.payload.metadata.benchmark === "bsm1_open_steady" && bsm1Comparison(source).benchmark.passed
               : canBranchFromDry(source)))
    throw new Fault("INVALID_BSM1_SEED", 422, steady ? "请选择本项目通过 IWA 核验的 100 天开环稳态，并保留标准工艺输入"
      : "请选择本项目已核验的 14 天开环旱天运行，并保留标准工艺输入");
  const point = savedPoint(source, series.timestamps.length - 1);
  const byId = new Map(point.nodes.map(n => [n.id, n]));
  for (const n of payload.nodes) {
    const parent = byId.get(n.node_id);
    n.initial_volume = parent.volume;
    n.initial_concentrations = { ...parent.concentrations };
  }
  Object.assign(payload.parameters, { hours: 336, steps_per_hour: 4, tolerance: 1e-9 });
  const seed = { ...point.seed, benchmark: job.payload.metadata.benchmark };
  payload.metadata = { benchmark: "bsm1_open_" + weather, case_sha256, standard_inputs: true, seed,
    ...(steady ? dry : branches[weather]), max_step_h: 0.05 };
  return seed;
}

const solids = ["X_I", "X_S", "X_BH", "X_BA", "X_P"];
export function weatherComparison({ job, series }, m = job.payload.metadata, selection) {
  const top = selection?.top ?? series.node_data.L1;
  const q = selection?.q ?? series.edge_data.discharge.flow_rate, times = series.timestamps;
  if (times.length !== 1345 || m.reference.length !== times.length || m.forcing?.length !== times.length ||
      q.length !== times.length || times.some((t, i) => t !== i / 4))
    throw new Fault("ARTIFACT_INVALID", 422, "天气工况核验需要 0–336 h 的完整 15 分钟时间轴");
  // IWA water balance in m³/h. Its measured influent and fixed wasting rate are independent of the output artifact.
  const expectedQ = m.forcing.map(sample => (sample.at(-1) - 385) / 24);
  const flow = { matched: 0, max_abs: 0, max_time_h: 0, unit: "m³/h" };
  for (const [i, target] of expectedQ.entries()) {
    if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(q[i]))
      throw new Fault("ARTIFACT_INVALID", 422, "天气工况出水流量无效 · " + times[i] + " h");
    const error = Math.abs(q[i] - target);
    if (q[i] > 0 && error <= 1e-10 * Math.max(1, target)) flow.matched++;
    if (error > flow.max_abs) Object.assign(flow, { max_abs: error, max_time_h: times[i] });
  }
  const rows = times.map((time_h, i) => ({
    index: i, time_h, flow_m3_h: q[i], reference_flow_m3_h: expectedQ[i], nh: top.S_NH[i], nh_reference: m.reference[i][0],
    tss: 0.75 * solids.reduce((sum, k) => sum + top[k][i], 0), tss_reference: m.reference[i][1],
  }));
  function compare(key) {
    let matched = 0, sumSquares = 0, max = 0, peak = 0, weighted = 0, targetWeighted = 0, volume = 0, targetVolume = 0;
    for (const row of rows) {
      const actual = row[key], target = row[key + "_reference"], error = Math.abs(actual - target);
      if (error <= m.atol + m.rtol * Math.abs(target)) matched++;
      sumSquares += error * error;
      if (error > max) { max = error; peak = row.index; }
      if (row.time_h >= 168 && row.time_h < 336) {
        const v = q[row.index] / 4;
        volume += v;
        weighted += actual * v;
        const referenceV = expectedQ[row.index] / 4;
        targetVolume += referenceV;
        targetWeighted += target * referenceV;
      }
    }
    const mean = (sum, weight) => Number.isFinite(sum) && Number.isFinite(weight) && weight > 0 ? sum / weight : null;
    const week_mean = mean(weighted, volume), reference_week_mean = mean(targetWeighted, targetVolume);
    const week_passed = Number.isFinite(week_mean) && Number.isFinite(reference_week_mean) &&
      Math.abs(week_mean - reference_week_mean) <= m.atol + m.rtol * Math.abs(reference_week_mean);
    return { matched, rmse: Math.sqrt(sumSquares / rows.length), max_abs: max, max_time_h: times[peak],
      week_mean, reference_week_mean, week_passed };
  }
  const nh = compare("nh"), tss = compare("tss");
  return { rows, benchmark: { weather: weatherOf(m.benchmark), points: rows.length, flow,
    passed: [nh, tss, flow].every(s => s.matched === rows.length) && nh.week_passed && tss.week_passed,
    nh, tss, seed: m.seed, ...(m.published_week ? { published_week: m.published_week } : {}), atol: m.atol, rtol: m.rtol, reference_sha256: m.reference_sha256,
    reference_source: m.reference_source, reference_seed_sha256: m.reference_seed_sha256,
    forcing_sha256: m.forcing_sha256, forcing_source: m.forcing_source } };
}
