import { basisAliases, customConversion, quantity } from "./udm-units.js";
import { isIntensive, convertTemperature, rangeError } from "./intensive.js";
import { Fault } from "./fault.js";
import { graphLimits } from "./solver-settings.js";

const fail = (detail) => {
  throw new Fault("INVALID_FORCING", 422, detail);
};
export const maxFileBytes = 1024 * 1024;
const maxRows = 20001;
export const timeScales = { h: 1, d: 24, min: 1 / 60, s: 1 / 3600 };
export const flowScales = {
  "m³/h": 1,
  "m³/d": 1 / 24,
  "m³/s": 3600,
  "L/s": 3.6,
  "L/min": 0.06,
  "L/h": 0.001,
};
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function parts(line, separator) {
  if (!separator) return line.trim().split(/\s+/);
  const out = [];
  let pos = 0;
  while (pos <= line.length) {
    let cell = "";
    if (line[pos] === '"') {
      pos++;
      while (pos < line.length && !(line[pos] === '"' && line[pos + 1] !== '"')) {
        if (line[pos] === '"') pos++;
        cell += line[pos++];
      }
      if (line[pos++] !== '"') fail("文件引号未闭合");
    } else {
      const end = line.indexOf(separator, pos);
      cell = line.slice(pos, end < 0 ? undefined : end);
      pos = end < 0 ? line.length : end;
      if (cell.includes('"')) fail("文件列的引号位置无效");
    }
    out.push(cell.trim());
    if (pos === line.length) break;
    if (line[pos++] !== separator) fail("文件分隔符无效");
  }
  return out;
}
function linesOf(text) {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > maxFileBytes)
    fail("请选择不超过 1 MiB 的 UTF-8 表格");
  return text
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split(/\r\n|\n|\r/);
}
function header(line) {
  const sep = ["\t", ",", ";"].find((s) => line.includes(s));
  const names = parts(line, sep);
  if (
    !names.length ||
    names.length > graphLimits.components + 2 ||
    names.some((n) => !n || n.length > 160) ||
    new Set(names).size !== names.length
  )
    fail("第 1 行需要不重复的列名");
  return { names, sep };
}
export function fileColumns(text) {
  return header(linesOf(text)[0]).names;
}
const validKeys = (obj, keys) =>
  obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every((k) => keys.includes(k));
function planMapping(mapping, fields, kinds, volume) {
  let aliases;
  try { aliases = basisAliases(fields,kinds); } catch (e) { fail(e.message); }
  const targets = ["time", "flow", ...fields.map((f) => f.key)];
  if (
    !fields.length ||
    new Set(targets).size !== targets.length ||
    !Array.isArray(mapping) ||
    mapping.length !== targets.length ||
    new Set(mapping.map((m) => m?.column)).size !== targets.length
  )
    fail("时间、流量及每个项目组分都须映射到独立的文件列");
  return targets.map((key, i) => {
    const m = mapping.find((item) => item?.key === key);
    if (
      !validKeys(m, ["key", "column", "unit"]) ||
      typeof m.column !== "string" ||
      !m.column.trim() ||
      m.column.length > 160 ||
      typeof m.unit !== "string" ||
      m.unit.length > 120
    )
      fail("缺少列映射或单位 · " + key);
    let scale, field;
    if (i === 0) scale = Object.hasOwn(timeScales, m.unit) && timeScales[m.unit];
    else if (i === 1) {
      const u = m.unit.replace("m3", "m³");
      scale = Object.hasOwn(flowScales, u) && flowScales[u];
    } else if (isIntensive(fields[i-2])) {
      field=fields[i-2];
      if (field.quantity==="temperature" && ["°C","K"].includes(m.unit)) {
        scale=1;
      } else if (field.quantity==="water_age" && Object.hasOwn(timeScales,m.unit)) scale=timeScales[m.unit];
    } else {
      const f = fields[i - 2],
        from = quantity(m.unit, f.basis, aliases),
        to = quantity(f.unit, f.basis, aliases);
      if (
        from &&
        to &&
        new Set([...Object.keys(from.dims), ...Object.keys(to.dims)]).size === 2 &&
        Object.entries(to.dims).every(([k, v]) => from.dims[k] === v) &&
        to.dims.volume === -1
      )
        scale = from.scale / to.scale;
      else scale = customConversion(m.unit, f.unit, aliases, volume);
    }
    if (!Number.isFinite(scale) || !(scale > 0))
      fail(
        key +
          " 的文件单位 " +
          m.unit +
          " 无法换算到 " +
          (i === 0 ? "h" : i === 1 ? "m³/h" : fields[i - 2].unit),
      );
    return { key, column: m.column, unit: m.unit, scale, field };
  });
}
function checkInterval(interval) {
  if (interval !== undefined && (!Number.isFinite(interval) || interval <= 0))
    fail("声明的等间隔必须大于 0 h");
}
export function importSeries({ name, text, mapping, interval_h }, fields, sha256, kinds, volume) {
  if (typeof name !== "string" || !name.trim() || name.length > 256) fail("需要有效的源文件名");
  const lines = linesOf(text),
    { names, sep } = header(lines[0]);
  if (lines.length < 3 || lines.length > maxRows + 1) fail("进水表需要 2–20001 个采样点");
  checkInterval(interval_h);
  const plan = planMapping(mapping, fields, kinds, volume);
  const indices = plan.map((m) => {
    const idx = names.indexOf(m.column);
    if (idx < 0) fail("文件缺少列 " + m.column);
    return idx;
  });
  const times_h = [],
    values = [];
  let lastRaw = -1;
  for (let i = 1; i < lines.length; i++) {
    const cells = parts(lines[i], sep);
    if (cells.length !== names.length) fail("第 " + (i + 1) + " 行列数不符");
    const row = indices.map((index, j) => {
      const raw = cells[index],
        v = plan[j].field?.quantity==="temperature" ? convertTemperature(plan[j].field,Number(raw),plan[j].unit)
          : Number(raw) * plan[j].scale;
      const error=plan[j].field && rangeError(plan[j].field,v);
      if (error) fail("第 "+(i+1)+" 行 "+error);
      if (!numberPattern.test(raw) || !Number.isFinite(v) || (!plan[j].field && v < 0))
        fail("第 " + (i + 1) + " 行 " + plan[j].column + " 需要非负有限数值");
      return v;
    });
    const raw = row.shift(),
      hour = interval_h === undefined ? raw : (i - 1) * interval_h;
    if (raw <= lastRaw || (i === 1 && hour !== 0) || Math.abs(raw - hour) > 2e-7)
      fail("第 " + (i + 1) + " 行时间须从 0 起严格递增，并符合声明的采样间隔");
    lastRaw = raw;
    times_h.push(hour);
    values.push(row);
  }
  return {
    times_h,
    columns: plan.slice(1).map((m) => m.key),
    units: ["m³/h", ...fields.map((f) => f.unit)],
    values,
    interpolation: "linear",
    source: {
      name,
      sha256,
      mapping: plan.map(({ key, column, unit }) => ({ key, column, unit })),
      ...(interval_h === undefined ? {} : { interval_h }),
    },
  };
}
// Native project imports contain normalized rows. Recheck the metadata and units before using them.
export function validateSeries(s, fields, kinds, volume) {
  if (
    !validKeys(s, ["times_h", "columns", "units", "values", "interpolation", "source", "window"]) ||
    s.interpolation !== "linear" ||
    !validKeys(s.source, ["name", "sha256", "mapping", "interval_h"]) ||
    typeof s.source.name !== "string" ||
    !s.source.name.trim() ||
    s.source.name.length > 256 ||
    !/^[a-f0-9]{64}$/.test(s.source.sha256)
  )
    fail("进水来源或插值方式无效");
  planMapping(s.source.mapping, fields, kinds, volume);
  checkInterval(s.source.interval_h);
  const units = new Map([["flow", "m³/h"], ...fields.map((f) => [f.key, f.unit])]);
  if (
    !Array.isArray(s.columns) ||
    !Array.isArray(s.units) ||
    s.columns.length !== units.size ||
    s.units.length !== units.size ||
    new Set(s.columns).size !== units.size ||
    s.columns.some((k, i) => !units.has(k) || s.units[i] !== units.get(k)) ||
    !Array.isArray(s.times_h) ||
    s.times_h.length < 2 ||
    s.times_h.length > maxRows ||
    s.times_h[0] !== 0 ||
    !Array.isArray(s.values) ||
    s.values.length !== s.times_h.length
  )
    fail("进水表的时间轴、组分或单位与项目不匹配");
  if (s.window !== undefined) checkWindow(s);
  const columns=s.columns.map(k=>fields.find(f=>f.key===k && isIntensive(f)));
  for (let i = 0; i < s.times_h.length; i++) {
    const h = s.times_h[i],
      row = s.values[i];
    if (
      !Number.isFinite(h) ||
      (i > 0 && h <= s.times_h[i - 1]) ||
      (s.source.interval_h !== undefined && h !== i * s.source.interval_h) ||
      !Array.isArray(row) ||
      row.length !== units.size ||
      row.some((x,j) => !Number.isFinite(x) || (x < 0 && !columns[j]))
    )
      fail("进水表第 " + (i + 2) + " 行时间或数值无效");
    for (const [j,f] of columns.entries()) {
      const error=f && rangeError(f,row[j]);
      if (error) fail("进水表第 "+(i+2)+" 行 "+error);
    }
  }
}
function checkWindow({window, times_h}) {
  if (!validKeys(window,["start_index","end_index"]) ||
      !Number.isSafeInteger(window.start_index) || !Number.isSafeInteger(window.end_index) ||
      window.start_index < 0 || window.end_index <= window.start_index || window.end_index >= times_h.length)
    fail("进水切片需要原表内从 0 编号的起止点，起点须早于终点");
}

// Keep all original samples in the project for the next proposal. Only the selected
// closed interval, its absolute offsets and the original source go into the worker.
export function activeSeries(s, hours) {
  if (s?.window === undefined) return s;
  checkWindow(s);
  const {window,...raw}=s;
  const {start_index:a,end_index:b}=window, start_h=s.times_h[a], end_h=s.times_h[b];
  const slice={...window,start_h,end_h,total_points:s.times_h.length};
  const times_h=s.times_h.slice(a,b+1).map((t,i) =>
    s.source.interval_h === undefined ? t-start_h : i*s.source.interval_h);
  // Subtracting absolute sample times can make a complete window appear
  // too short (e.g. 0.3 - 0.1). Snap only the cut, never the source table.
  if (hours > times_h.at(-2) && Math.abs(times_h.at(-1)-hours) <= 4*Number.EPSILON*end_h)
    times_h[times_h.length-1]=hours;
  return {...raw,times_h,values:s.values.slice(a,b+1),source:{...s.source,slice}};
}

// Locate in the original, uncut axis. A neighbouring sample is a hint, never
// an instruction to silently round the requested segment boundary.
function sampleLookup(times, requested_h) {
  if (!Number.isFinite(requested_h) || requested_h<0) throw new Fault("INVALID_INPUT",422,"原表时刻须为非负小时数");
  const info={requested_h,total_points:times.length,original_end_h:times.at(-1)};
  const point=i=>i<0 || i>=times.length ? null : {index:i,time_h:times[i]};
  const next=times.findIndex(t=>t>=requested_h);
  const i=next===-1 ? times.length : next;
  if (times[i]===requested_h) return {...info,...point(i)};
  const equal=[i-1,i].filter(j=>Math.abs(times[j]-requested_h)<=4*Number.EPSILON*requested_h);
  return equal.length===1 ? {...info,...point(equal[0])} :
    {...info,index:null,before:point(i-1),after:point(i)};
}

export function seriesSummary(input,requested_h) {
  const s = activeSeries(input);
  return {
    source: s.source,
    ...(requested_h!==undefined && {lookup:sampleLookup(input.times_h,requested_h)}),
    columns: s.columns,
    units: s.units,
    points: s.times_h.length,
    start_h: s.times_h[0],
    end_h: s.times_h.at(-1),
    interpolation: s.interpolation,
  };
}
export function sampleColumn(s, index, time) {
  let lo = 0,
    hi = s.times_h.length - 1;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (s.times_h[mid] <= time) lo = mid;
    else hi = mid;
  }
  if (time === s.times_h[hi]) return s.values[hi][index];
  const w = (time - s.times_h[lo]) / (s.times_h[hi] - s.times_h[lo]);
  return s.values[lo][index] + w * (s.values[hi][index] - s.values[lo][index]);
}


// Persisted rows are in project units. Reapply the original column mapping when
// a project changes a factor so a previously imported file retains its meaning.
export function rescaleSeries(series, fields, before, after, volume, nextVolume = volume) {
  const original = planMapping(series.source.mapping, fields, before, volume);
  const revised = planMapping(series.source.mapping, fields, after, nextVolume);
  const factors = new Map(revised.map((m,i) => [m.key, m.scale / original[i].scale]));
  if (series.columns.some(k => factors.get(k) !== 1)) {
    series.values = series.values.map(row => row.map((value,i) => value * factors.get(series.columns[i])));
    validateSeries(series, fields, after, nextVolume);
  }
}
