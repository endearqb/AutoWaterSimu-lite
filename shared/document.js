import { basisAliases, customMeasure, molarConcentration } from "./udm-units.js";
import { intensive, lowerLimit, rangeError, validateClasses } from "./intensive.js";
import { quantityRegistry } from "./quantity-kinds.js";
import { defaults, methods } from "./solver-settings.js";
import { rescaleSeries, validateSeries } from "./inlet-series.js";

// The persisted document is never rebuilt from React Flow's display objects.
import { Fault } from "./fault.js";
import { compositeShapeError, compositesOf } from "./composites.js";
import { addableNodeLabels, nodeKindLabels, vocabularyError } from "./vocabulary.js";
export { addableNodeLabels };
export { Fault };
export const object = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.hasOwn(o, k);
export const ownValue = (o, k) =>
  o != null && Object.hasOwn(o, k) ? o[k] : undefined;
const safe = (k) =>
  typeof k === "string" &&
  k.length > 0 &&
  !["__proto__", "prototype", "constructor"].includes(k);
function check(ok, message) {
  if (!ok) throw new Fault("INVALID_DOCUMENT", 422, message);
}
function equivalent(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => equivalent(v, b[i]));
  if (object(a) && object(b))
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((k) => own(b, k) && equivalent(a[k], b[k]))
    );
  return false;
}
function mergeAlias(target, key, value, location) {
  // Normalize storage keys, but keep the original JSON value, including an empty string.
  if (own(target, key) && !equivalent(target[key], value))
    throw new Fault(
      "ALIAS_CONFLICT",
      422,
      location + " 存在不同值 " + JSON.stringify([target[key], value]),
    );
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}
const graphKeys = [
  "schema_version",
  "graph_id",
  "name",
  "nodes",
  "edges",
  "viewport",
  "ui_state",
  "exported_at",
  "metadata",
];
const metaKeys = [
  "customParameters",
  "component_schema",
  "calculationParameters",
  "timeSegments",
];
/**
 * What a run depends on: the project without its revision numbers, node positions, port
 * handles, viewport and canvas annotations. Moving nodes or marking zones leaves it unchanged.
 */
export function computeContent(model) {
  const { revision: _r, compute_revision: _c, ...rest } = model;
  const copy = structuredClone(rest);
  const g = copy.editor;
  if (object(g)) {
    delete g.viewport;
    delete g.ui_state;
    for (const n of Array.isArray(g.nodes) ? g.nodes : []) if (object(n)) delete n.position;
    for (const e of Array.isArray(g.edges) ? g.edges : [])
      if (object(e)) for (const k of ["sourceHandle", "targetHandle"]) delete e[k];
  }
  return copy;
}
/** The newest revision that changed computed content. Projects saved before it existed use their revision. */
export const computeRevision = (model) =>
  Number.isSafeInteger(model?.compute_revision) ? model.compute_revision : model?.revision;
/** Zone colours name host semantic tokens; the canvas maps them for light and dark themes. */
export const zoneColors = ["neutral", "blue", "green", "amber", "violet"];
export const zoneLabelMax = 24;
/** Canvas zones: named groups of nodes, kept in ui_state so they never reach a run. */
export const zonesOf = (g) => (Array.isArray(g?.ui_state?.zones) ? g.ui_state.zones : []);
// A point is the original automatic placement hint; null records an explicitly placed node.
function setLayoutHint(g, id, point) {
  g.ui_state ??= {};
  g.ui_state.layout_hints ??= {};
  g.ui_state.layout_hints[id] = point;
}
function zoneFault(message, id) {
  return new Fault("INVALID_ZONE", 422, message, id === undefined ? undefined : { object_type: "zone", object_id: id });
}
function checkZones(g) {
  if (!own(g, "ui_state") || !own(g.ui_state, "zones")) return;
  const list = g.ui_state.zones;
  check(Array.isArray(list), "ui_state.zones 应为数组");
  const ids = new Set(), members = new Set(), nodes = new Set(g.nodes.map((n) => n.id));
  for (const z of list) {
    check(object(z) && Object.keys(z).every((k) => ["id", "label", "color", "node_ids"].includes(k)) &&
      safe(z.id) && z.id.length <= 64 && !ids.has(z.id), "分区重复或属性无效：" + z?.id);
    check(typeof z.label === "string" && z.label.trim() && z.label.length <= zoneLabelMax, z.id + " 的分区名称须为 1–" + zoneLabelMax + " 字");
    check(zoneColors.includes(z.color), z.id + " 的分区颜色须为 " + zoneColors.join(" / "));
    check(Array.isArray(z.node_ids) && z.node_ids.length > 0, z.id + " 至少包含一个节点");
    for (const id of z.node_ids) {
      check(nodes.has(id), z.id + " 引用了不存在的节点 " + id);
      check(!members.has(id), id + " 同时属于多个分区");
      members.add(id);
    }
    ids.add(z.id);
  }
}
function setZone(g, op) {
  const { id, label, color, node_ids } = op;
  if (!safe(id) || id.length > 64 || !/^[A-Za-z0-9_.-]+$/.test(id)) throw zoneFault("分区 ID 须为 1–64 个字母、数字、下划线、点或连字符", id);
  const name = typeof label === "string" ? label.trim() : "";
  // eslint-disable-next-line no-control-regex -- Zone names must reject control characters.
  if (!name || name.length > zoneLabelMax || /[\u0000-\u001f\u007f]/.test(name))
    throw zoneFault("分区名称须为 1–" + zoneLabelMax + " 字", id);
  if (color !== undefined && !zoneColors.includes(color)) throw zoneFault("分区颜色须为 " + zoneColors.join(" / "), id);
  if (!Array.isArray(node_ids) || !node_ids.length || node_ids.length > 200) throw zoneFault("分区须包含 1–200 个节点", id);
  const members = [...new Set(node_ids)];
  for (const n of members)
    if (typeof n !== "string" || !g.nodes.some((x) => x.id === n))
      throw new Fault("OBJECT_NOT_FOUND", 404, "找不到节点 " + n + "，它可能已被删除或改名", { object_type: "node", object_id: n });
  g.ui_state = object(g.ui_state) ? g.ui_state : {};
  const list = zonesOf(g).map((z) => ({ ...z, node_ids: [...z.node_ids] }));
  const prev = list.find((z) => z.id === id);
  const next = { id, label: name, color: color ?? prev?.color ?? "neutral", node_ids: members };
  if (prev && prev.label === next.label && prev.color === next.color && prev.node_ids.join("\n") === members.join("\n")) return false;
  // A node belongs to one zone: joining this one takes it out of any other.
  for (const z of list) if (z.id !== id) z.node_ids = z.node_ids.filter((n) => !members.includes(n));
  if (prev) Object.assign(prev, next);
  else list.push(next);
  g.ui_state.zones = list.filter((z) => z.node_ids.length);
  return true;
}
function checkComposites(g) {
  if (!own(g, "ui_state") || !own(g.ui_state, "composites")) return;
  const list = g.ui_state.composites, ids = new Set();
  check(Array.isArray(list) && list.length <= 32, "ui_state.composites 应为最多 32 项的数组");
  for (const c of list) {
    const error = compositeShapeError(c);
    check(!error, error);
    check(!ids.has(c.id), "合成量 ID 重复：" + c.id);
    ids.add(c.id);
  }
}
function checkVocabulary(g) {
  if (!own(g, "ui_state") || !own(g.ui_state, "vocabulary")) return;
  const error = vocabularyError(g.ui_state.vocabulary);
  check(!error, "ui_state.vocabulary：" + error);
}
/** Replaces the project's words: a set and the words it overrides; empty restores the template's. */
function setVocabulary(g, op) {
  const next = {
    ...(op.preset !== undefined && { preset: op.preset }),
    ...(op.words !== undefined && object(op.words) && Object.keys(op.words).length && { words: Object.fromEntries(Object.entries(op.words).map(([k, w]) => [k, typeof w === "string" ? w.trim() : w])) }),
  };
  const error = vocabularyError(op.words !== undefined && !object(op.words) ? { ...next, words: op.words } : next);
  if (error) throw new Fault("INVALID_VOCABULARY", 422, error, { object_type: "vocabulary", object_id: "project" });
  const before = g.ui_state?.vocabulary;
  if (JSON.stringify(before ?? {}) === JSON.stringify(next)) return false;
  g.ui_state = object(g.ui_state) ? g.ui_state : {};
  if (Object.keys(next).length) g.ui_state.vocabulary = next;
  else delete g.ui_state.vocabulary;
  return true;
}
/** Composites are read from runs only; their definition is checked here and their units at reading. */
function setComposite(g, op) {
  const next = { id: op.id, label: typeof op.label === "string" ? op.label.trim() : op.label, unit: typeof op.unit === "string" ? op.unit.trim() : op.unit, terms: op.terms };
  const error = compositeShapeError(next, components(g));
  if (error) throw new Fault("INVALID_COMPOSITE", 422, error, { object_type: "composite", object_id: String(op.id) });
  const list = compositesOf(g).map((c) => structuredClone(c));
  const at = list.findIndex((c) => c.id === next.id);
  if (at >= 0 && equivalent(list[at], next)) return false;
  if (at < 0 && list.length >= 32) throw new Fault("INVALID_COMPOSITE", 422, "最多定义 32 个合成量");
  if (at >= 0) list[at] = structuredClone(next);
  else list.push(structuredClone(next));
  g.ui_state = object(g.ui_state) ? g.ui_state : {};
  g.ui_state.composites = list;
  return true;
}
/** Takes deleted nodes out of their zones; a zone left empty goes with them. */
function pruneZones(g) {
  if (!zonesOf(g).length) return;
  const nodes = new Set(g.nodes.map((n) => n.id));
  g.ui_state.zones = zonesOf(g)
    .map((z) => ({ ...z, node_ids: z.node_ids.filter((n) => nodes.has(n)) }))
    .filter((z) => z.node_ids.length);
}
export const volumeModeLabels = { fixed: "恒容", variable: "变容" };
export const supportsVolumeMode = (type, family = "") =>
  (type === "tank" || type === "udm") && (!family || ["material_balance", "udm", "asm1"].includes(family));
export const projectVersion = g => g?.metadata?.component_schema?.quantity_classes !== undefined ? "aw_project.v2" : "aw_project.v1";
// Report unsupported feedback controls before importing or freezing any part of a project.
// Ordinary recirculation and scheduled inflow are open-loop hydraulic features.
export function requireOpenLoop(document) {
  const graph = document?.editor ?? document;
  const prefix = document?.editor ? "editor." : "";
  const fields = [];
  for (const [part, owner] of [[document,""], [graph?.metadata,prefix+"metadata."],
    [graph?.metadata?.calculationParameters,prefix+"metadata.calculationParameters."],
    [document?.runtime_options,"runtime_options."], ...(prefix ? [[graph,prefix]] : [])]) {
    if (!object(part)) continue;
    for (const key of ["control","controllers","sensors","actuators","control_state","closed_loop"])
      if (own(part,key)) fields.push(owner+key);
  }
  if (Array.isArray(graph?.edges)) graph.edges.forEach((edge, i) => {
    const row = edge?.data ?? edge;
    if (row?.flow_rule === "controlled" || row?.actuator_id !== undefined)
      fields.push(prefix+"edges["+i+"]"+(edge.id ? " ("+edge.id+")" : ""));
  });
  if (fields.length) throw new Fault("UNSUPPORTED_CONTROL",422,
    "Lite 仅支持开环项目，检测到控制字段 " + fields.join("、"), {fields});
}

export function validateGraph(g) {
  requireOpenLoop(g);
  check(
    object(g) && g.schema_version === (projectVersion(g)==="aw_project.v2" ? "canvas_graph.v2" : "canvas_graph.v1"),
    "画布版本与强度量声明不匹配",
  );
  check(
    typeof g.graph_id === "string" &&
      g.graph_id &&
      typeof g.name === "string" &&
      typeof g.exported_at === "string" &&
      Number.isFinite(Date.parse(g.exported_at)),
    "画布标识、名称或导出日期无效",
  );
  check(
    Array.isArray(g.nodes) && Array.isArray(g.edges),
    "需要 nodes 和 edges",
  );
  for (const key of ["metadata", "viewport", "ui_state"])
    if (own(g, key)) check(object(g[key]), key + " 应为对象");

  if (g.metadata?.quantity_kinds !== undefined) {
    try { quantityRegistry(g.metadata.quantity_kinds); } catch (e) { check(false, e.message); }
  }
  const schema=g.metadata?.component_schema;
  const typed=Object.keys(schema?.quantity_classes ?? {});
  if (schema?.quantity_classes !== undefined) {
    const fields=components(g).map(key=>{
      const row=Array.isArray(g.metadata.customParameters) && g.metadata.customParameters.find(p=>p?.name===key);
      return {key,unit:componentUnit(g,key),basis:row?.basis,basis_key:row?.basis_key};
    });
    validateClasses(schema,fields,msg=>check(false,msg));
  }
  const nodes = new Set(),
    edges = new Set();
  for (const n of g.nodes) {
    check(
      object(n) &&
        safe(n.id) &&
        !nodes.has(n.id) &&
        safe(n.type) &&
        object(n.data) &&
        Number.isFinite(n.position?.x) &&
        Number.isFinite(n.position?.y),
      "节点重复或位置/属性无效：" + n?.id,
    );
    if (n.volume_mode !== undefined) {
      check(supportsVolumeMode(n.type), n.id + " 仅普通池和 UDM 池可设置容积模式");
      check(["fixed", "variable"].includes(n.volume_mode), n.id + " 的容积模式须为 fixed 或 variable");
    }
    for (const key of typed) {
      const value=ownValue(n.data,key);
      if (value == null || value==="") continue;
      const error=rangeError({key,...intensive(schema,key)},value);
      if (error) check(false,n.id+" · "+error);
    }
    if (n.forcing !== undefined) {
      check(n.type === "input", n.id + " 仅进水节点可设置时间序列");
      validateSeries(n.forcing, componentFields(g), g.metadata?.quantity_kinds, Number(n.data.volume ?? 1));
    }
    nodes.add(n.id);
  }
  for (const e of g.edges) {
    check(
      object(e) &&
        safe(e.id) &&
        !edges.has(e.id) &&
        nodes.has(e.source) &&
        nodes.has(e.target) &&
        (!own(e, "data") || object(e.data)),
      "连线重复、引用缺失或属性无效：" + e?.id,
    );
    if (e.data?.kind !== undefined)
      check(["hydraulic", "transfer"].includes(e.data.kind), e.id + " 的连线类型无效");
    if (e.data?.flow_rule !== undefined) {
      check(e.data.kind !== "transfer" && ["fixed","inlet","balance"].includes(e.data.flow_rule), e.id + " 水力规则无效");
      if (e.data.flow_rule === "inlet") check(g.nodes.some(n => n.id === e.source && n.type === "input"),e.id+" 须从进水节点发出");
    }
    for (const key of typed) {
      const tr=ownValue(e.data?.concentration_transform,key);
      if (tr) check((tr.a ?? 1)===1 && (tr.b ?? 0)===0, e.id+" · "+key+" 为强度量，只允许随水输运");
    }
    edges.add(e.id);
    for (const k of ["sourceHandle", "targetHandle"])
      if (own(e, k))
        check(typeof e[k] === "string", e.id + "." + k + " 应为字符串");
  }
  if (own(g.ui_state ?? {}, "layout_hints")) {
    const hints = g.ui_state.layout_hints;
    check(object(hints), "ui_state.layout_hints 应为按节点 ID 索引的对象");
    for (const [id, point] of Object.entries(hints))
      check(nodes.has(id) && (point === null || (object(point) && Number.isFinite(point.x) && Number.isFinite(point.y))),
        "自动布局的位置提示无效：" + id);
  }
  checkZones(g);
  checkComposites(g);
  checkVocabulary(g);
}
// Compare exact decimal literals without converting their coefficients to doubles.
function decimalKey(text) {
  const [coefficient, exponent = "0"] = text.toLowerCase().split("e");
  const [whole, fraction = ""] = coefficient.replace(/^-/, "").split(".");
  const digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  return (
    (text.startsWith("-") ? "-" : "") +
    significant +
    "e" +
    (BigInt(exponent) -
      BigInt(fraction.length) +
      BigInt(digits.length - significant.length))
  );
}
export function parseDocumentText(text) {
  text = text.replace(/^\uFEFF/, "");
  const document = JSON.parse(text, (key, value, context) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (context?.source &&
          decimalKey(context.source) !== decimalKey(String(value))))
    )
      throw new Fault(
        "UNREPRESENTABLE_NUMBER",
        422,
        "字段 " + key + " 的数值超出可往返保存的精度",
      );
    return value;
  });
  checkUniqueKeys(text);
  return document;
}

export function checkUniqueKeys(text) {
  // JSON.parse otherwise silently keeps only the last occurrence of a duplicate key. The text has parsed, so a
  // linear scan suffices; it jumps over each string with indexOf, as a regex over a long string literal can exhaust the stack.
  const scopes = [];
  let slash = text.indexOf("\\");
  const backslash = from => {
    if (slash !== -1 && slash < from) slash = text.indexOf("\\", from);
    return slash;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") scopes.push(new Set());
    else if (ch === "[") scopes.push(null);
    else if (ch === "}" || ch === "]") scopes.pop();
    else if (ch === '"') {
      let end = i + 1, quote = text.indexOf('"', end);
      for (let b = backslash(end); b !== -1 && b < quote; b = backslash(end)) {
        end = b + 2;
        if (end > quote) quote = text.indexOf('"', end);
      }
      let k = quote + 1;
      while (text[k] === " " || text[k] === "\t" || text[k] === "\n" || text[k] === "\r") k++;
      if (text[k] === ":") {
        const key = JSON.parse(text.slice(i, quote + 1)),
          names = scopes.at(-1);
        if (names.has(key))
          throw new Fault("DUPLICATE_KEY", 422, "重复的 JSON 字段 " + key);
        names.add(key);
      }
      i = quote;
    }
  }
}
export function projectExportFilename(name, projectId) {
  const stem = name.trim()
    .replace(/[<>:"/\\|?*\p{Cc}]+/gu, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .replace(/\.json$/i, "") || projectId;
  const reserved = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(stem);
  const base = reserved ? "_" + stem : stem;
  // Imported names can exceed the filesystem limit. Leave five bytes for ".json".
  const { read } = new TextEncoder().encodeInto(base, new Uint8Array(250));
  return base.slice(0, read) + ".json";
}
export function importDocument(raw, id, now) {
  check(object(raw), "需要 JSON 对象");
  requireOpenLoop(raw);
  let wrapper = {},
    g = structuredClone(raw);
  if (["aw_project.v1","aw_project.v2"].includes(g.schema_version)) {
    wrapper = g;
    g = wrapper.editor;
    check(
      object(g) && wrapper.schema_version===projectVersion(g) && ["canvas_graph.v1","canvas_graph.v2"].includes(g.schema_version),
      "项目内的画布版本无效",
    );
    check(
      typeof wrapper.project_id === "string" &&
        Number.isSafeInteger(wrapper.revision) &&
        wrapper.revision >= 1,
      "项目标识或修订号无效",
    );
  }
  if (g.schema_version && !["canvas_graph.v1","canvas_graph.v2"].includes(g.schema_version))
    throw new Fault("UNSUPPORTED_VERSION", 422, String(g.schema_version));
  const edgeConfigs = g.edgeParameterConfigs;
  const legacyIndicators = ["version", "exportedAt", ...metaKeys].some((k) =>
    own(g, k),
  );
  if (!g.schema_version && !legacyIndicators)
    throw new Fault("UNSUPPORTED_VERSION", 422, "无法识别的画布格式");
  if (
    own(g, "version") &&
    !["1.0", "1.1", "legacy-flow-export.v1"].includes(g.version)
  )
    throw new Fault("UNSUPPORTED_VERSION", 422, "legacy " + g.version);
  if (own(g, "metadata")) check(object(g.metadata), "metadata 应为对象");
  const meta = g.metadata ?? {};
  check(object(meta), "metadata 应为对象");
  for (const k of Object.keys(g)) {
    if (graphKeys.includes(k)) continue;
    if (k === "edgeParameterConfigs") {
      delete g[k];
      continue;
    }
    if (metaKeys.includes(k)) mergeAlias(meta, k, g[k], k);
    else if (k === "exportedAt") mergeAlias(g, "exported_at", g[k], k);
    else {
      if (!own(meta, "legacy")) meta.legacy = {};
      check(object(meta.legacy), "metadata.legacy 应为对象");
      mergeAlias(meta.legacy, k, g[k], "metadata.legacy." + k);
    }
    delete g[k];
  }
  if (Object.keys(meta).length || own(g, "metadata")) g.metadata = meta;
  if (!g.schema_version) {
    g.schema_version = "canvas_graph.v1";
    g.graph_id ??= "graph_" + id;
    g.name ??= "导入模型";
    g.exported_at ??= now;
  }
  if (legacyIndicators && Array.isArray(g.edges)) {
    for (const edge of g.edges)
      if (object(edge))
        for (const k of ["sourceHandle", "targetHandle"])
          if (edge[k] === null) delete edge[k];
  }
  validateGraph(g);
  for (const e of g.edges) {
    const d = e.data;
    if (!d) continue;
    if (own(d, "flow")) {
      mergeAlias(d, "flow_rate", d.flow, e.id + ".flow_rate");
      delete d.flow;
    }
    for (const k of Object.keys(d)) {
      const m = /^(.+)_([ab])$/.exec(k);
      if (
        !m ||
        (!components(g).includes(m[1]) &&
          !g.nodes.some((n) => own(n.data, m[1])))
      )
        continue;
      check(safe(m[1]), "无效组分");
      const transforms = (d.concentration_transform ??= {});
      check(object(transforms), "concentration_transform 应为对象");
      if (!own(transforms, m[1])) transforms[m[1]] = {};
      const pair = transforms[m[1]];
      check(object(pair), "无效的边变换 " + e.id);
      mergeAlias(pair, m[2], d[k], e.id + "." + k);
      delete d[k];
    }
  }
  if (edgeConfigs !== undefined) {
    check(object(edgeConfigs), "edgeParameterConfigs 应为对象");
    for (const [edgeId, config] of Object.entries(edgeConfigs)) {
      const edge = g.edges.find((e) => e.id === edgeId);
      check(
        edge && object(config),
        "edgeParameterConfigs 引用无效边 " + edgeId,
      );
      edge.data ??= {};
      edge.data.concentration_transform ??= {};
      const tr = edge.data.concentration_transform;
      check(object(tr), edgeId + ".concentration_transform 应为对象");
      for (const [component, pair] of Object.entries(config)) {
        check(safe(component) && object(pair), "无效的边参数 " + edgeId);
        if (!own(tr, component)) tr[component] = {};
        check(object(tr[component]), "无效的边变换 " + edgeId);
        for (const [k, v] of Object.entries(pair))
          mergeAlias(tr[component], k, v, edgeId + "." + component + "." + k);
      }
    }
  }
  const familyTypes = new Set(
    g.nodes
      .map((n) =>
        ownValue(
          {
            asm1: "asm1",
            asm1slim: "asm1slim",
            asmslim: "asm1slim",
            asm3: "asm3",
            udm: "udm",
          },
          n.type,
        ),
      )
      .filter(Boolean),
  );
  const family =
    familyTypes.size > 1
      ? "hybrid"
      : (familyTypes.values().next().value ?? "material_balance");
  const { compute_revision: _compute, ...kept } = wrapper;
  return {
    ...kept,
    schema_version: projectVersion(g),
    project_id: id,
    revision: 1,
    model_family: g.metadata?.template_source === "bsm1_open_flow" ? "bsm1_open_steady" :
      wrapper.model_family ?? (g.metadata?.authoring_mode === "blank" && family === "material_balance" ? "udm" : family),
    editor: g,
  };
}

export function components(g) {
  const meta = g.metadata || {};
  const result = new Set();
  for (const record of [
    ...(Array.isArray(meta.component_schema?.components)
      ? meta.component_schema.components
      : []),
    ...(Array.isArray(meta.customParameters) ? meta.customParameters : []),
  ]) {
    const k = typeof record === "string" ? record : record?.name;
    if (safe(k) && !["label", "volume"].includes(k)) result.add(k);
  }
  if (!result.size && g.nodes.some((n) => own(n.data, "COD")))
    result.add("COD");
  return [...result];
}
export function componentUnit(g, k) {
  const m = g.metadata || {};
  const specific = Array.isArray(m.customParameters)
    ? m.customParameters.find((p) => object(p) && p.name === k)?.unit
    : undefined;
  const unit = specific || m.component_schema?.unit;
  return typeof unit === "string" ? unit : "";
}
export function inventoryProject(graph) {
  if (!graph.metadata?.quantity_kinds?.length) return false;
  const keys = components(graph), aliases = basisAliases([],graph.metadata.quantity_kinds);
  return keys.length > 0 && keys.every(k => customMeasure(componentUnit(graph,k),aliases)?.extensive);
}
export function componentMeasures(graph, key) {
  const unit = componentUnit(graph,key);
  const cls=intensive(graph.metadata?.component_schema,key);
  if (cls) return {density:unit,offset:unit,flux:""};
  const native = graph.metadata?.quantity_kinds?.length ? customMeasure(unit,basisAliases([],graph.metadata.quantity_kinds)) : null;
  return {kind:native?.kind, flux:(native?.kind.base_unit ?? (molarConcentration(unit) ? "mol" : "g")) + "/h",
    density:native?.solverUnit ?? unit, offset:native?.extensive ? unit + "/m³" : unit};
}
export function materialComponents(graph) {
  return components(graph).filter(k=>!intensive(graph.metadata?.component_schema,k));
}
export function componentFields(graph) {
  const custom = graph.metadata?.customParameters;
  return components(graph).map(key => {
    const row = Array.isArray(custom) ? custom.find(p => p?.name === key) : null;
    return { key, label: row?.label ?? key, unit: componentUnit(graph, key), basis: row?.basis ?? "",
      ...(row?.basis_key !== undefined && { basis_key: row.basis_key }), ...intensive(graph.metadata?.component_schema,key) };
  });
}
export function missingInitials(graph) {
  const schema=graph.metadata?.component_schema;
  const blank=graph.metadata?.authoring_mode==="blank";
  if (!blank && !schema?.quantity_classes) return [];
  // Zero may be outside an intensive field's range. Never infer temperature
  // or age when the user adds a quantity or a new hydraulic node.
  const fields = components(graph).filter(k=>blank || intensive(schema,k));
  return graph.nodes.flatMap(node => {
    if (node.type === "input" && node.forcing) return [];
    const missing = fields.filter(key => {
      const value = ownValue(node.data, key);
      return value == null || value === "";
    });
    return missing.length ? [{node:node.id, type:node.type, components:missing}] : [];
  });
}
export function firstMissingInitial(graph) {
  const first = missingInitials(graph)[0];
  return first ? {node:first.node, component:first.components[0]} : null;
}
// Name a model field in a sentence and point the client at it, e.g. 「沉淀层 A 的氨氮初值」.
export function fieldPlace(g, object_type, entity, field, component, value) {
  const name = String(entity?.data?.label || entity?.id || "");
  let what = { label: "名称", volume: "容积", flow_rate: "流量" }[field];
  if (!what && component != null) {
    const row = componentFields(g).find(c => c.key === component);
    const comp = row && row.label !== component ? row.label : String(component);
    what = field === "a" ? comp + " 变换系数 a" : field === "b" ? comp + " 变换截距 b"
      : comp + (entity?.type === "input" ? " 进水浓度" : " 初值");
  }
  what ??= String(field);
  const shown = ["string", "number", "boolean"].includes(typeof value) ? (typeof value === "string" ? value.slice(0, 64) : value) : undefined;
  return {
    phrase: name + " 的" + (/^[\x21-\x7e]/.test(what) ? " " : "") + what,
    context: { object_type, object_id: entity?.id, ...(name ? { object_label: name } : {}), field,
      ...(component != null ? { component: String(component) } : {}), ...(shown !== undefined ? { value: shown } : {}) },
  };
}
export function lookupField(g, { object_type, object_id, field, component }) {
  if (!["node", "edge"].includes(object_type))
    throw new Fault("UNKNOWN_OBJECT_TYPE");
  const entity = (object_type === "edge" ? g.edges : g.nodes).find(
    (n) => n.id === object_id,
  );
  if (!entity) throw new Fault("OBJECT_NOT_FOUND", 404, "找不到" + (object_type === "edge" ? "连线 " : "节点 ") + object_id + "，它可能已被删除或改名", { object_type, object_id });
  const place = () => fieldPlace(g, object_type, entity, field, component);
  const spec = (key, unit, numeric, min = null) => ({
    entity,
    key,
    unit,
    numeric,
    min,
    value: ownValue(entity.data, key) ?? null,
  });
  if (component != null && ["label", "volume", "flow_rate"].includes(field))
    throw new Fault("UNEXPECTED_COMPONENT", 422, field + " 不接受组分参数");
  if (field === "label") return spec("label", "", false);
  if (object_type === "edge" && entity.data?.kind === "transfer")
    throw new Fault("INVALID_TRANSFER", 422, entity.id + " 的传质通量由项目组分和共享公式定义");
  if (object_type === "node" && field === "volume")
    return spec("volume", "m³", true, 0);
  if (object_type === "edge" && field === "flow_rate" && entity.data?.flow_rule === "balance")
    throw new Fault("INVALID_FLOW_RULE",422,entity.id+" 流量由恒容水量平衡求得");
  if (object_type === "edge" && field === "flow_rate")
    return spec("flow_rate", "m³/h", true, 0);
  if (!components(g).includes(component)) {
    const { context } = place();
    throw new Fault("UNKNOWN_COMPONENT", 422, "项目组分表中没有 " + String(component) + "，请先在组分表中添加，或改用已有组分", context);
  }
  const unit = componentUnit(g, component);
  if (object_type === "node" && field === "concentration")
    return spec(component, unit, true, lowerLimit(intensive(g.metadata?.component_schema,component) ?? {}));
  if (object_type === "edge" && ["a", "b"].includes(field)) {
    const tr = entity.data?.concentration_transform;
    if (
      tr !== undefined &&
      (!object(tr) || (own(tr, component) && !object(tr[component])))
    )
      throw new Fault("INVALID_TRANSFORM", 422, entity.id + " / " + component);
    return {
      entity,
      key: field,
      unit: field === "a" ? "1" : componentMeasures(g,component).offset,
      numeric: true,
      nested: component,
      value: ownValue(ownValue(tr, component), field) ?? null,
    };
  }
  const { phrase, context } = place();
  throw new Fault("UNKNOWN_FIELD", 422, phrase + "不是可编辑字段", context);
}
export function setField(g, change) {
  const f = lookupField(g, change);
  const value = change.value;
  const where = () => fieldPlace(g, change.object_type, f.entity, change.field, change.component, value);
  const kind=intensive(g.metadata?.component_schema,change.component);
  if (kind && value!==null) {
    const error=change.field==="concentration" ? rangeError({key:change.component,...kind},value) :
      value!==(change.field==="a" ? 1 : 0) && change.component+" 为强度量，只允许随水输运";
    if (error) throw new Fault("INVALID_VALUE",422,where().phrase+" · "+error,where().context);
  }
  if (
    f.numeric
      ? value !== null &&
        !(
          typeof value === "number" &&
          Number.isFinite(value) &&
          (f.min === undefined || f.min === null || value >= f.min)
        )
      : typeof value !== "string" || value.length > 256
  ) {
    const { phrase, context } = where();
    const unit = f.unit && f.unit !== "1" ? "，单位 " + f.unit : "";
    const reason = !f.numeric ? "须为不超过 256 字的文本"
      : typeof value === "string" ? "「" + value.slice(0, 32) + "」不是数字。请填写数值" + unit
      : typeof value === "number" && Number.isFinite(value) ? "不能小于 " + f.min + "（收到 " + value + "）"
      : "须为有限数值" + unit;
    throw new Fault("INVALID_VALUE", 422, phrase + reason, context);
  }
  if (change.unit !== undefined && change.unit !== f.unit) {
    const { phrase, context } = where();
    throw new Fault("UNIT_MISMATCH", 422, phrase + "使用 " + f.unit + "，提案写成了 " + String(change.unit).slice(0, 32) + "。请换算后按 " + f.unit + " 填写", { ...context, unit: f.unit });
  }
  if (value === f.value) return false;
  f.entity.data ??= {};
  if (f.nested) {
    f.entity.data.concentration_transform ??= {};
    if (!own(f.entity.data.concentration_transform, f.nested))
      f.entity.data.concentration_transform[f.nested] = {};
    f.entity.data.concentration_transform[f.nested][f.key] = value;
  } else {
    if (change.field === "volume" && f.entity.forcing && g.metadata?.quantity_kinds?.length) {
      const kinds = g.metadata.quantity_kinds;
      rescaleSeries(f.entity.forcing,componentFields(g),kinds,kinds,Number(f.value ?? 1),Number(value ?? 1));
    }
    f.entity.data[f.key] = value;
  }
  return true;
}

// Names a person reads for a shared transfer definition. The definition contract forbids extra
// keys, so these sit beside it in metadata.transfer_display and never reach the compiler.
export function transferDisplay(d) {
  const text = (v, max) => typeof v === "string" && v.trim() !== "" && v.length <= max && ![...v].some(c => c.charCodeAt(0) < 32);
  const table = (t, max) => object(t) && Object.keys(t).length <= 64 && Object.entries(t).every(([k, v]) => safe(k) && k.length <= 64 && text(v, max));
  const ok = object(d) && Object.keys(d).every(k => ["label", "names", "units", "values"].includes(k)) &&
    (d.label === undefined || text(d.label, 64)) && (d.names === undefined || table(d.names, 64)) &&
    (d.units === undefined || table(d.units, 32)) &&
    (d.values === undefined || (object(d.values) && Object.keys(d.values).length <= 16 &&
      Object.entries(d.values).every(([k, v]) => safe(k) && table(v, 64))));
  if (!ok) throw new Fault("INVALID_TRANSFER", 422, "显示名称需要 {label, names, units, values}，名称不超过 64 字、单位不超过 32 字");
  return structuredClone(d);
}
function enableUdm(model) {
  if (!["material_balance", "udm"].includes(model.model_family))
    throw new Fault("INVALID_NODE", 422, "当前项目的模型族不支持添加" + addableNodeLabels.udm);
  model.model_family = "udm";
}
export function editDocument(model, op) {
  const g = model.editor;
  const node = (id) => g.nodes.find((n) => n.id === id);
  switch (op.kind) {
    case "field":
      return setField(g, op);
    case "add_transfer_instance": {
      const { id, group, source, target, definition, parameters, display } = op;
      if (!safe(id) || !safe(group) || g.edges.some(e => e.id === id) || source === target ||
          !node(source) || !node(target) || !object(parameters))
        throw new Fault("INVALID_TRANSFER", 422, id + " · 核对界面 ID、组名、端点和实例参数");
      const groups = ((g.metadata ??= {}).transfer_groups ??= {});
      if (definition !== undefined) {
        if (own(groups, group) || !object(definition)) throw new Fault("INVALID_TRANSFER", 422, group + " · 新定义需使用尚未占用的组名");
        groups[group] = structuredClone(definition);
        if (display !== undefined) (g.metadata.transfer_display ??= {})[group] = transferDisplay(display);
      } else if (display !== undefined) throw new Fault("INVALID_TRANSFER", 422, group + " · 显示名称随共享定义一起提供");
      else if (!own(groups, group)) throw new Fault("INVALID_TRANSFER", 422, group + " · 首个界面须提供共享定义");
      g.edges.push({ id, source, target, data: { kind:"transfer", group, parameters:structuredClone(parameters) } });
      return true;
    }
    case "set_transfer_definition": {
      const groups = g.metadata?.transfer_groups;
      if (!safe(op.id) || !own(groups ?? {}, op.id) || !object(op.definition))
        throw new Fault("INVALID_TRANSFER", 422, op.id + " · 请选择已有共享定义");
      if (equivalent(groups[op.id], op.definition)) return false;
      groups[op.id] = structuredClone(op.definition);
      return true;
    }
    case "set_transfer_parameters": {
      const data = g.edges.find(e => e.id === op.id)?.data;
      if (data?.kind !== "transfer" || !object(op.parameters))
        throw new Fault("INVALID_TRANSFER", 422, op.id + " · 请选择已有传质界面");
      if (equivalent(data.parameters, op.parameters)) return false;
      data.parameters = structuredClone(op.parameters);
      return true;
    }
    case "add_transfer": {
      const {id, source, target, component, formula} = op;
      if (!safe(id) || g.edges.some(e => e.id === id) || source === target ||
          ![source, target].every(k => node(k) && !["input","output"].includes(node(k).type)) ||
          !components(g).includes(component) || typeof formula !== "string" || !formula.trim() || formula.length > 512)
        throw new Fault("INVALID_TRANSFER", 422, "核对传质边 ID、内部端点、组分与通量公式");
      const groups = ((g.metadata ??= {}).transfer_groups ??= {});
      if (Object.hasOwn(groups,id)) throw new Fault("INVALID_TRANSFER", 422, "传质定义 ID 重复");
      groups[id] = {parameters:{}, edge_parameters:[], definitions:[],
        bindings:{Cs:{at:"source", weights:{[component]:1}}, Ct:{at:"target", weights:{[component]:1}}},
        flux_g_h:{[component]:formula}};
      g.edges.push({id, source, target, data:{kind:"transfer", group:id, parameters:{}}});
      return true;
    }
    case "transfer_formula": {
      const edge = g.edges.find(e => e.id === op.id && e.data?.kind === "transfer");
      const group = ownValue(g.metadata?.transfer_groups,edge?.data.group);
      if (!group || !Object.hasOwn(group.flux_g_h,op.component) || typeof op.formula !== "string" ||
          !op.formula.trim() || op.formula.length > 512) throw new Fault("INVALID_TRANSFER", 422, "组分或通量公式无效");
      if (group.flux_g_h[op.component] === op.formula) return false;
      group.flux_g_h[op.component] = op.formula;
      return true;
    }
    case "set_zone":
      return setZone(g, op);
    case "leave_zones": {
      // The workbench takes nodes out of whichever zones hold them, in one revision.
      if (!Array.isArray(op.node_ids) || !op.node_ids.length) throw zoneFault("请选择要移出分区的节点");
      const before = JSON.stringify(zonesOf(g));
      if (!zonesOf(g).length) return false;
      g.ui_state.zones = zonesOf(g)
        .map((z) => ({ ...z, node_ids: z.node_ids.filter((n) => !op.node_ids.includes(n)) }))
        .filter((z) => z.node_ids.length);
      return JSON.stringify(g.ui_state.zones) !== before;
    }
    case "set_composite":
      return setComposite(g, op);
    case "set_vocabulary":
      return setVocabulary(g, op);
    case "delete_composite": {
      if (!compositesOf(g).some((c) => c.id === op.id))
        throw new Fault("INVALID_COMPOSITE", 422, "合成量不存在：" + op.id, { object_type: "composite", object_id: String(op.id) });
      g.ui_state.composites = compositesOf(g).filter((c) => c.id !== op.id);
      return true;
    }
    case "delete_zone": {
      if (!zonesOf(g).some((z) => z.id === op.id)) throw zoneFault("分区不存在：" + op.id, op.id);
      g.ui_state.zones = zonesOf(g).filter((z) => z.id !== op.id);
      return true;
    }
    case "move": {
      const n = node(op.id);
      if (!n || !Number.isFinite(op.x) || !Number.isFinite(op.y))
        throw new Fault("INVALID_POSITION");
      if (n.position.x === op.x && n.position.y === op.y) return false;
      Object.assign(n.position, { x: op.x, y: op.y });
      setLayoutHint(g, n.id, null);
      return true;
    }
    case "move_nodes": {
      // A box selection or a zone moves together, in one revision.
      if (!Array.isArray(op.moves) || !op.moves.length || op.moves.length > 500) throw new Fault("INVALID_POSITION");
      const targets = op.moves.map((m) => [node(m?.id), m]);
      if (new Set(op.moves.map((m) => m?.id)).size !== op.moves.length ||
          targets.some(([n, m]) => !n || !Number.isFinite(m.x) || !Number.isFinite(m.y)))
        throw new Fault("INVALID_POSITION");
      let changed = false;
      for (const [n, m] of targets) {
        if (n.position.x === m.x && n.position.y === m.y) continue;
        Object.assign(n.position, { x: m.x, y: m.y });
        setLayoutHint(g, n.id, null);
        changed = true;
      }
      return changed;
    }
    case "viewport": {
      if (![op.x, op.y, op.zoom].every(Number.isFinite) || op.zoom <= 0)
        throw new Fault("INVALID_VIEWPORT");
      const v = g.viewport || {};
      if (v.x === op.x && v.y === op.y && v.zoom === op.zoom) return false;
      g.viewport = { ...v, x: op.x, y: op.y, zoom: op.zoom };
      return true;
    }
    case "add_node": {
      if (
        !safe(op.id) ||
        node(op.id) ||
        (op.placement !== undefined && op.placement !== "auto") ||
        !["input", "tank", "output", "udm"].includes(op.type) ||
        ![op.x, op.y].every(Number.isFinite)
      )
        throw new Fault("INVALID_NODE");
      if (op.type === "udm") enableUdm(model);
      g.nodes.push({
        id: op.id,
        type: op.type,
        position: { x: op.x, y: op.y },
        data: {
          label: nodeKindLabels(g)[op.type],
        },
      });
      setLayoutHint(g, op.id, op.placement === "auto" ? { x: op.x, y: op.y } : null);
      return true;
    }
    case "convert_node": {
      const target = node(op.id);
      if (!target || op.expected_type !== "tank" || target.type !== op.expected_type || op.type !== "udm")
        throw new Fault("INVALID_NODE", 422, "请选择" + addableNodeLabels.tank + "并核对当前节点类型");
      if (own(model.udm_workspace?.bindings ?? {}, op.id) ||
          Object.keys(target.data).some(k => k.startsWith("udm_") || k.startsWith("asm1_")))
        throw new Fault("INVALID_NODE", 422, op.id + " 已有专用动力学或模型绑定");
      enableUdm(model);
      target.type = "udm";
      return true;
    }
    case "reconnect":
    case "connect": {
      const existing = g.edges.find((e) => e.id === op.id);
      if (
        !safe(op.id) ||
        (op.kind === "connect" ? !!existing : !existing) ||
        !node(op.source) ||
        !node(op.target) ||
        op.source === op.target ||
        node(op.source).type === "output" ||
        node(op.target).type === "input"
      )
        throw new Fault("INVALID_CONNECTION");
      if (op.kind === "reconnect") {
        if (existing.source === op.source && existing.target === op.target)
          return false;
        for (const side of ["source", "target"]) {
          if (existing[side] !== op[side]) delete existing[side + "Handle"];
          existing[side] = op[side];
        }
        return true;
      }
      const e = { id: op.id, source: op.source, target: op.target, data: {} };
      for (const k of ["sourceHandle", "targetHandle"])
        if (op[k] != null) {
          if (!safe(op[k])) throw new Fault("INVALID_HANDLE");
          e[k] = op[k];
        }
      g.edges.push(e);
      return true;
    }
    case "default_unit": {
      if (typeof op.value !== "string" || op.value.length > 48)
        throw new Fault("INVALID_UNIT");
      const unit = op.value.trim();
      if ((g.metadata?.component_schema?.unit ?? "") === unit) return false;
      g.metadata ??= {};
      g.metadata.component_schema ??= {};
      if (!object(g.metadata.component_schema))
        throw new Fault("INVALID_DOCUMENT", 422, "component_schema 应为对象");
      g.metadata.component_schema.unit = unit;
      return true;
    }
    case "setting": {
      if (![...Object.keys(defaults), "max_step_h"].includes(op.key)) throw new Fault("UNKNOWN_FIELD");
      g.metadata ??= {};
      const params = g.metadata.calculationParameters ??= {};
      if (!object(params)) throw new Fault("INVALID_DOCUMENT", 422, "运行设置应为对象");
      if (op.key === "max_step_h" && op.value == null) {
        if (!own(params, op.key)) return false;
        delete params[op.key];
        return true;
      }
      if (op.key === "solver_method" ? !methods.includes(op.value) :
          !Number.isFinite(op.value) || op.value <= 0 || (op.key === "steps_per_hour" && !Number.isInteger(op.value)))
        throw new Fault("INVALID_VALUE");
      if (params[op.key] === op.value) return false;
      params[op.key] = op.value;
      return true;
    }
    case "delete": {
      const removed = g.edges
        .filter((e) =>
          op.object_type === "node"
            ? e.source === op.id || e.target === op.id
            : e.id === op.id,
        )
        .map((e) => e.id);
      for (const id of Object.keys(g.metadata?.transfer_groups ?? {})) {
        if (g.edges.some(e => e.data?.group === id && !removed.includes(e.id))) continue;
        delete g.metadata.transfer_groups[id];
        if (object(g.metadata.transfer_display)) delete g.metadata.transfer_display[id];
      }
      for (const s of Array.isArray(g.metadata?.timeSegments)
        ? g.metadata.timeSegments
        : [])
        for (const k of ["edgeOverrides", "edge_overrides"])
          if (object(s[k])) for (const id of removed) delete s[k][id];

      if (op.object_type === "node" && node(op.id)) {
        g.nodes = g.nodes.filter((n) => n.id !== op.id);
        g.edges = g.edges.filter(
          (e) => e.source !== op.id && e.target !== op.id,
        );
        pruneZones(g);
        if (g.ui_state?.layout_hints) delete g.ui_state.layout_hints[op.id];
        return true;
      }
      if (op.object_type === "edge" && g.edges.some((e) => e.id === op.id)) {
        g.edges = g.edges.filter((e) => e.id !== op.id);
        return true;
      }
      throw new Fault("OBJECT_NOT_FOUND", 404);
    }
    default:
      throw new Fault("UNKNOWN_OPERATION");
  }
}
