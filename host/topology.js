import { createHash } from "node:crypto";
import { classKeys, classError, classMap, intensive, isIntensive, rangeError, convertTemperature } from "../shared/intensive.js";
import { importSeries, rescaleSeries, seriesSummary } from "../shared/inlet-series.js";
import { basisAliases, basisKey, customMeasure, customConversion, quantity, rateUnitPreview, reportingBasis, stableBasisKey } from "../shared/udm-units.js";
import {
  Fault,
  addableNodeLabels,
  components,
  materialComponents,
  componentFields,
  componentUnit,
  missingInitials,
  inventoryProject,
  editDocument,
  object,
  supportsVolumeMode,
  volumeModeLabels,
  zoneColors,
  zonesOf,
} from "../shared/document.js";
import { compositeFormula, compositesOf, compositeTermMax } from "../shared/composites.js";
import { graphLimits } from "../shared/solver-settings.js";
import { presetOf, vocabularyKeys, vocabularyPresets, wordsOf } from "../shared/vocabulary.js";

const options = {
  arrange_layout: [],
  add_node: ["type", "label", "volume", "x", "y"],
  set_components: ["fields"],
  set_quantity_kinds: ["kinds"],
  migrate_basis: ["mapping"],
  fill_missing_initials: ["node_ids", "values"],
  set_initials: ["values"],
  convert_node: ["expected_type", "type"],
  rename_node: ["label"],
  move_node: ["x", "y"],
  delete_node: [],
  add_transfer: ["source", "target", "component", "formula"],
  transfer_formula: ["component", "formula"],
  add_transfer_instance: ["source", "target", "group", "parameters"],
  set_transfer_definition: ["definition"],
  set_transfer_parameters: ["parameters"],
  import_forcing: ["file"],
  slice_forcing: ["start_index","end_index"],
  clear_forcing: [],
  set_flow_rule: ["rule"],
  set_volume_mode: ["volume_mode"],
  set_run_settings: ["settings"],
  add_edge: ["source", "target", "flow_rate"],
  reconnect_edge: ["source", "target"],
  delete_edge: [],
  set_zone: ["label", "node_ids"],
  delete_zone: [],
  set_composite: ["label", "unit", "terms"],
  delete_composite: [],
  set_vocabulary: [],
};
export const topologySchema = {
  type: "array",
  description:
    "按顺序执行的拓扑提案。id 为稳定对象 ID。arrange_layout 使用 id=graph，预览整理整个现有流程图。add_node 需要 type、label、volume(m³，须大于零；进水、排口等 input/output 节点也要填，可用 1)、x、y。纯总量项目的 tank、udm 节点可省略 volume，参考容积为 1 m³，空白建模保留未填初值。新增节点的水温、水龄需用 set_initials 或 fill_missing_initials 明确填写。convert_node 用 expected_type=tank、type=udm 将混合槽原位转换为真实反应池；rename_node 需要 label；move_node 需要 x、y；delete_node 连同关联边删除；add_edge 需要 source、target、flow_rate(m³/h)；reconnect_edge 需要 source、target，保留原边工程参数；delete_edge 只需 id。add_transfer 以 Cs/Ct 表示源/目标浓度，提供 source、target、component、formula（该组分基准单位/h）；transfer_formula 更新该边所在共享组的组分通量。多组分界面用 add_transfer_instance(id,source,target,group,parameters)。首条同时给 definition（可附 display 中文名称与单位），或 apply_catalog 并指定 group、两端、实例参数、roles（目录中命名节点到实际节点的映射）。后续界面复用该组。set_transfer_definition 修改整组，set_transfer_parameters 按边修改实例。set_zone 用 label、node_ids 和可选 color 新建或整体替换画布分区（如缺氧区、好氧区、泥水分离），node_ids 为完整成员表，应是画布上相邻的一段工序（不相邻的成员会让分区框跨过其他节点），一个节点只属于一个分区，已在其他分区的节点会移入；delete_zone 解散分区并保留节点。分区只影响画布显示和后续用分区名指代节点，不改变计算输入。set_composite 用 id（字母开头）、label、unit（目标浓度单位，如 mg N/L）和 terms 新建或整体替换合成量，如总氮、总 COD；delete_composite 删除。合成量只用于读取结果，不改变计算输入，已有运行可直接按其 ID 读取。set_vocabulary 用 id=project 设定界面用词：preset 选整套（water 水处理、material 物料流程），words 逐项覆盖 inlet、outlet、effluent、flow、volume、recycle（每项 1–8 字），两者都省略时恢复模板默认；用词只改变显示，不改变计算输入。",
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      kind: { type: "string", required: true, enum: [...Object.keys(options), "apply_catalog"] },
      id: { type: "string", required: true },
      type: { type: "string", enum: ["input", "tank", "output", "udm"] },
      expected_type: { type: "string", enum: ["tank", "udm", "input", "output"] },
      entry_id: { type: "string" },
      start_index: {type:"integer",description:"slice_forcing 按进水原表从 0 编号的起点，保留整表供后续切片。"},
      end_index: {type:"integer",description:"slice_forcing 的终点，含此样本。下一段 start_index 取本段 end_index。"},
      settings: {type:"object",additionalProperties:false,properties:{hours:{type:"number"},steps_per_hour:{type:"integer"},
        tolerance:{type:"number"},solver_method:{type:"string",enum:["scipy_solver","lsoda","bdf_sparse"]},
        max_step_h:{oneOf:[{type:"number"},{type:"null"}]}}},
      group: { type: "string" },
      rule: {type:"string",enum:["fixed","inlet","balance"]},
      volume_mode: {type:"string", enum:["fixed","variable"], description:"set_volume_mode 设置普通池或 UDM 池的容积模式。fixed 恒容（默认），variable 按净进流量蓄水或放水。"},
      file: {type:"object",additionalProperties:true,description:"UTF-8 表格 {name,text,mapping:[{key,column,unit}],interval_h?}，key 包含 time、flow 和全部项目组分"},
      definition: { type: "object", additionalProperties: true },
      display: { type: "object", additionalProperties: true, description: "随新共享定义提供的显示名称 {label, names, units, values}：label 定义名；names 参数、变量和实例参数的中文名；units 参数单位；values 实例参数取值说明，如 {above_feed:{\"1\":\"进料层以上\"}}" },
      parameters: { type: "object", additionalProperties: true },
      roles: { type: "object", additionalProperties: true },
      target_ids: { type: "array", items: { type: "string" } },
      kinds: {type:"array", description:"set_quantity_kinds 用 id=project 登记完整计量表。1 个 symbol 等于 factor 个 base_unit。报表默认使用 report_unit。",
        items:{type:"object", additionalProperties:false, properties:{
          key:{type:"string",required:true}, label:{type:"string",required:true}, base_unit:{type:"string",required:true},
          report_unit:{type:"string"}, units:{type:"array",required:true,items:{type:"object",additionalProperties:false,properties:{
            symbol:{type:"string",required:true}, factor:{type:"number",required:true}, source:{type:"string",required:true}}}}}}},
      fields: {
        type: "array", description: `set_components 提交完整项目组分表，最多 ${graphLimits.components} 项。已有初值、反应绑定或传质引用的组分须先迁移才能删除或改单位、基准。`,
        items: { type: "object", additionalProperties: false, properties: {
          key: { type:"string", required:true, description:"项目内唯一的稳定组分键，供局部变量 canonical 引用。" },
          label: { type:"string", required:true, description:"组分显示名称。" },
          unit: { type:"string", required:true, description:"项目计量可直接填已登记单位或其每体积单位，如 件、箱/m³、kWh、元/L。传统 UDM 状态浓度须与 g/m³ 或 mol/m³ 数值等值，如 mg/L、mmol/L、mg/L as CaCO₃。g/L 须先换算数值。" },
          basis: { type:"string", description:"项目自定义种类从单位推断，可省略。传统报告基准，如 CaCO₃、N、COD。单位内已标明基准时可填空字符串，填写时须与单位一致。Ca 与 CaCO₃ 表示不同基准。" },
          quantity_class: {type:"string",enum:["extensive","intensive"],description:"默认物料。温度或水龄填 intensive，不填物料基准，不参与库存、负荷、反应或传质。"},
          quantity: {type:"string",enum:["temperature","water_age"],description:"温度单位 °C 或 K，水龄单位 h（内部节点每小时增加 1 h）。"},
          range: {type:"object",additionalProperties:false,properties:{min:{type:"number"},max:{type:"number"}}},
          mixing_weight: {type:"string",enum:["flow","specific_heat"]},
          specific_heat: {type:"object",additionalProperties:false,properties:{value:{type:"number",required:true},unit:{type:"string",required:true,enum:["J/(kg·K)","kJ/(kg·K)"]},source:{type:"string",required:true}}},
          basis_key: {type:"string", description:"项目为同一计量基准登记的稳定标识。其他组分可沿用该映射，基准名也可写在单位中。"},
        } },
      },
      values: { type: "object", additionalProperties: true },
      mapping: { type:"object", additionalProperties:true, description:"migrate_basis 使用 id=project，将原基准名映射到稳定键，名称取自组分的 basis 或单位中的显式基准。预览受影响的初值、进水序列、连线和反应池绑定。" },
      units: { type: "object", additionalProperties: true },
      label: { type: "string" },
      node_ids: { type: "array", items: { type: "string" }, description: "set_zone 的完整成员；fill_missing_initials 用 id=project、选中节点 ID 及各组分的显式 values，仅填这些节点的缺项。" },
      color: { type: "string", enum: zoneColors, description: "set_zone 的分区颜色，缺省时沿用原色或 neutral。" },
      volume: { type: "number" },
      x: { type: "number", description: "add_node 给出工序和支路的横向位置提示，分批连线时画布会沿主流向自动分层。move_node 指定确切位置。" },
      y: { type: "number", description: "同一工序共用行或列。侧面留给污泥、旁路和跨级回流。后续自动排列以手动移动过的节点为锚点。" },
      source: { type: "string" },
      target: { type: "string" },
      flow_rate: { type: "number" },
      component: { type: "string" }, formula: { type: "string" },
      preset: { type: "string", enum: vocabularyPresets.map((p) => p.id) },
      words: { type: "object", additionalProperties: false, description: "set_vocabulary 逐项覆盖的界面用词。", properties: Object.fromEntries(Object.entries(vocabularyKeys).map(([k, v]) => [k, { type: "string", description: v.role + "，水处理为「" + v.water + "」" }])) },
      unit: { type: "string", description: "set_composite 的目标浓度单位，基准须与各项换算后一致，如 mg N/L、mg COD/L、mol P/m³。" },
      terms: { type: "array", description: `set_composite 的完整项表包含 1–${compositeTermMax} 项，每项为组分 × 系数。系数为数值，或模型参数名（取各运行冻结值）。组分基准与目标不同时用 unit 给出换算单位，如 X_BH 计入总氮用 {component:X_BH, coefficient:ixb, unit:g N/g COD}。同基准时系数无量纲。`,
        items: { type: "object", additionalProperties: false, properties: {
          component: { type: "string", required: true },
          coefficient: { required: true, oneOf: [{ type: "number" }, { type: "string" }] },
          unit: { type: "string" },
        } } },
    },
  },
};
function invalid(message) {
  throw new Fault("INVALID_TOPOLOGY", 422, message);
}
function missing(object_type, object_id) {
  throw new Fault("OBJECT_NOT_FOUND", 404, "找不到" + (object_type === "edge" ? "连线 " : "节点 ") + object_id + "，它可能已被删除或改名", { object_type, object_id });
}
function named(value) {
  return (
    typeof value === "string" &&
    value.trim() &&
    value.length <= 256 &&
    // eslint-disable-next-line no-control-regex -- Model names must reject control characters.
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}
function endpoints(edge) {
  return (
    edge.source +
    (edge.sourceHandle ? "[" + edge.sourceHandle + "]" : "") +
    " → " +
    edge.target +
    (edge.targetHandle ? "[" + edge.targetHandle + "]" : "")
  );
}

function setComponents(model, fields, migration = false) {
  const g = model.editor;
  if (Array.isArray(fields) && fields.length > graphLimits.components)
    throw new Fault("INVALID_TOPOLOGY", 422, `项目组分共 ${fields.length} 项，最多 ${graphLimits.components} 项`,
      {object_type:"project", object_id:model.project_id, field:"fields", count:fields.length, limit:graphLimits.components});
  if (!Array.isArray(fields) ||
      fields.some(f => !object(f) || !named(f.key) || f.key.length > 64 ||
        ["label", "volume", "flow_rate", "source", "target", "concentration_transform", "prototype", "__proto__"].includes(f.key) || Object.hasOwn(Object.prototype, f.key) ||
        !named(f.label) ||
        Object.keys(f).some(k => !["key", "label", "unit", "basis", "basis_key", ...classKeys].includes(k)))) invalid("组分需要有效的键、名称、单位和计量基准");
  if (new Set(fields.map(f => f.key)).size !== fields.length) invalid("组分键重复");
  for (const f of fields) {
    const error=classError(f);
    if (error) invalid(f.key+" · "+error);
    if (isIntensive(f) && !["udm","material_balance"].includes(model.model_family)) invalid("固定工艺模板不支持强度量");
  }
  const before = componentFields(g);
  let priorAliases;
  try { priorAliases = basisAliases(before, g.metadata?.quantity_kinds); } catch { priorAliases = new Map(); } // Ambiguous imports cannot supply inherited aliases.
  let aliases;
  try {
    const declared = basisAliases(fields,g.metadata?.quantity_kinds);
    fields = fields.map(f => {
      if (isIntensive(f)) return {...f,basis:""};
      if (customMeasure(f.unit,declared)) return {...f,basis:f.basis ?? ""};
      const label = basisKey(reportingBasis(f));
      const stable = declared.get(label) ?? priorAliases.get(label);
      return stable && f.basis_key === undefined ? {...f, basis_key:stable} : f;
    });
    aliases = basisAliases(fields, g.metadata?.quantity_kinds);
  } catch (e) { invalid(e.message); }
  const next = new Map(fields.map(f => [f.key, f]));
  for (const [i, f] of fields.entries()) {
    let issue;
    if (!named(f.unit)) issue = {field:"unit", message:f.key + " 需要有效的项目单位"};
    else if (typeof f.basis !== "string" || f.basis.length > 160) issue = {field:"basis", message:f.key + " 的项目计量基准须为不超过 160 字符的字符串"};
    else if (!isIntensive(f) && model.model_family === "udm") issue = rateUnitPreview(f, aliases);
    if (issue?.field) throw new Fault("INVALID_TOPOLOGY", 422, "set_components.fields[" + i + "]." + issue.field + " · " + issue.message,
      {object_type:"project", object_id:model.project_id, component:f.key, field:issue.field});
  }
  for (const old of before) {
    const f = next.get(old.key);
    const oldKey = customMeasure(old.unit,priorAliases)?.kind.key ?? old.basis_key ?? basisKey(reportingBasis(old),priorAliases);
    if (f && isIntensive(f)===isIntensive(old) && f.unit === old.unit && f.basis === old.basis && (migration || oldKey === (customMeasure(f.unit,aliases)?.kind.key ?? basisKey(reportingBasis(f),aliases)))) continue;
    const n = g.nodes.find(n => n.data[old.key] != null && n.data[old.key] !== "");
    const inlet = g.nodes.find(n => n.forcing?.columns?.includes(old.key));
    const e = g.edges.find(e => Object.hasOwn(e.data?.concentration_transform ?? {}, old.key));
    const bound = Object.entries(model.udm_workspace?.bindings ?? {}).find(([, b]) =>
      b.variable_bindings?.some(v => v.canonical_var === old.key));
    const group = Object.entries(g.metadata?.transfer_groups ?? {}).find(([, g]) =>
      Object.hasOwn(g.flux_g_h, old.key) || Object.values(g.bindings).some(b => Object.hasOwn(b.weights, old.key)));
    if (n || inlet || e || bound || group)
      throw new Fault("COMPONENT_IN_USE", 422, old.key + " 仍被引用，需先迁移 " +
        (n ? n.id + ".concentration." + old.key : inlet ? inlet.id + ".forcing" : e?.id ?? bound?.[0] ?? group[0]));
    for (const node of g.nodes) delete node.data[old.key];
  }
  g.metadata ??= {};
  const custom = g.metadata.customParameters;
  g.metadata.component_schema = { ...g.metadata.component_schema, components: fields.map(f => f.key) };
  const classes=classMap(fields), typed=Object.keys(classes).length>0;
  if (typed) g.metadata.component_schema.quantity_classes=classes;
  else delete g.metadata.component_schema.quantity_classes;
  g.schema_version=typed ? "canvas_graph.v2" : "canvas_graph.v1";
  model.schema_version=typed ? "aw_project.v2" : "aw_project.v1";
  g.metadata.customParameters = fields.map(({ key, ...data }) => ({
    ...Object.fromEntries(Object.entries((Array.isArray(custom) && custom.find(p => p?.name === key)) || {})
      .filter(([k]) => k !== "basis_key")), name: key, ...Object.fromEntries(Object.entries(data).filter(([k])=>!classKeys.includes(k))) }));
  return before;
}

function migrateBasis(model, mapping) {
  if (!object(mapping) || !Object.keys(mapping).length || Object.keys(mapping).length > graphLimits.components)
    invalid("提供需要迁移的基准名称及稳定键");
  const g = model.editor, fields = componentFields(g), impact = [];
  for (const [from, to] of Object.entries(mapping)) {
    const selected = fields.filter(f => basisKey(reportingBasis(f)) === basisKey(from));
    if (!selected.length || !stableBasisKey(to) || selected.some(f => f.basis_key && f.basis_key !== to))
      invalid("基准名称或稳定键无效 · " + from);
    const keys = selected.map(f => f.key);
    for (const f of selected) f.basis_key = to;
    const groups = Object.entries(g.metadata?.transfer_groups ?? {}).filter(([, def]) =>
      keys.some(k => Object.hasOwn(def.flux_g_h, k) || Object.values(def.bindings).some(b => Object.hasOwn(b.weights, k)))).map(([id]) => id);
    impact.push({from, to, components:keys,
      initials:g.nodes.filter(n => keys.some(k => n.data[k] != null && n.data[k] !== "")).map(n => n.id),
      inlets:g.nodes.filter(n => n.forcing && keys.some(k => n.forcing.columns.includes(k))).map(n => n.id),
      edges:g.edges.filter(e => e.data?.kind !== "transfer" || groups.includes(e.data.group)).map(e => e.id),
      bindings:Object.entries(model.udm_workspace?.bindings ?? {}).filter(([, b]) =>
        b.variable_bindings.some(v => keys.includes(v.canonical_var))).map(([id]) => id)});
  }
  setComponents(model, fields, true);
  return impact;
}

// Apply only to a private document copy, both when generating and when committing a proposal.
export function editTopology(model, topology, onHydraulicEdit) {
  const graph = model.editor;
  const notes = [];
  for (const op of topology) {
    if (!object(op) || !Object.hasOwn(options, op.kind) || !named(op.id))
      invalid("请提供操作类型及有效的对象 ID");
    const referenceVolume = op.kind === "add_node" && !Object.hasOwn(op,"volume") &&
      ["tank","udm"].includes(op.type) && inventoryProject(graph);
    const keys = ["id", "kind", ...options[op.kind]];
    if (
      keys.some((k) => !Object.hasOwn(op, k) && !(referenceVolume && k === "volume")) ||
      Object.keys(op).some((k) => !keys.includes(k) && !(op.kind === "set_flow_rule" && k==="flow_rate") && !(op.kind === "set_initials" && ["volume", "expected_type", "units"].includes(k)) && !(op.kind === "add_transfer_instance" && ["definition", "display"].includes(k)) && !(op.kind === "set_zone" && k === "color") && !(op.kind === "set_vocabulary" && ["preset", "words"].includes(k)))
    )
      invalid(op.kind + " 需要 " + keys.join(", "));
    const { id, kind, x, y, label, type, volume = 1, source, target, flow_rate } =
      op;
    if ("label" in op && !named(label))
      invalid(id + " 名称为空、过长或含控制字符");
    const node = graph.nodes.find((n) => n.id === id);
    const edge = graph.edges.find((e) => e.id === id);
    const apply = (change) => editDocument(model, change);
    const set = (field, value, component, unit) =>
      apply({
        kind: "field",
        object_type: "node",
        object_id: id,
        field,
        value,
        component,
        ...(unit !== undefined ? { unit } : {}),
      });
    switch (kind) {
      case "import_forcing": {
        if (node?.type!=="input" || !object(op.file) || typeof op.file.text!=="string" ||
            Object.keys(op.file).some(k=>!["name","text","mapping","interval_h"].includes(k))) invalid(id+" 需要进水节点与文件映射");
        const hash=createHash("sha256").update(op.file.text).digest("hex");
        const previous=node.forcing?.source.name ?? "常数进水";
        node.forcing=importSeries(op.file,componentFields(graph),hash,graph.metadata?.quantity_kinds,Number(node.data.volume ?? 1));
        const s=node.forcing;
        onHydraulicEdit?.(op,{previous,series:seriesSummary(s)});
        notes.push(id+" · "+s.source.name+" · "+s.times_h.length+" 点 · 0–"+s.times_h.at(-1)+" h · 线性插值 · "+s.columns.join("、"));
        break;
      }
      case "slice_forcing": {
        if (node?.type !== "input" || !node.forcing) invalid(id+" 需要已导入的进水时间序列");
        const s=node.forcing, prior=s.window;
        const previous=prior ? "原表 "+prior.start_index+"–"+prior.end_index : "完整原表";
        s.window={start_index:op.start_index,end_index:op.end_index};
        const series=seriesSummary(s);
        if (op.start_index===0 && op.end_index===s.times_h.length-1) delete s.window;
        onHydraulicEdit?.(op,{previous,series});
        const {start_h,end_h}=series.source.slice;
        notes.push(id+" · "+s.source.name+" · 原表 "+op.start_index+"–"+op.end_index+" · "+start_h+"–"+end_h+" h");
        break;
      }
      case "clear_forcing":
        if (node?.type!=="input" || !node.forcing) invalid(id+" 没有已导入的进水时间序列");
        notes.push(id+" · "+node.forcing.source.name+" → 常数进水");
        onHydraulicEdit?.(op,{previous:node.forcing.source.name});
        delete node.forcing;
        break;
      case "set_run_settings": {
        if (!["project",model.project_id].includes(id) || !object(op.settings) || !Object.keys(op.settings).length)
          invalid("运行设置需要当前项目及至少一个字段");
        for (const [key,value] of Object.entries(op.settings)) apply({kind:"setting",key,value});
        notes.push("运行设置 · "+Object.entries(op.settings).map(([k,v])=>k+" = "+(v ?? "自动")).join("、"));
        break;
      }
      case "set_volume_mode": {
        if (!supportsVolumeMode(node?.type) || !["fixed", "variable"].includes(op.volume_mode))
          invalid(id + " 需要普通池或 UDM 池及有效的容积模式");
        if (op.volume_mode === "variable" && !supportsVolumeMode(node.type, model.model_family))
          invalid(id + " 所在的项目仅支持恒容池");
        const before = node.volume_mode ?? "fixed";
        onHydraulicEdit?.(op, {previous: before});
        if (op.volume_mode === "fixed") delete node.volume_mode;
        else node.volume_mode = op.volume_mode;
        notes.push(id + " · " + volumeModeLabels[before] + " → " + volumeModeLabels[op.volume_mode]);
        break;
      }
      case "set_flow_rule": {
        if (!edge || edge.data?.kind==="transfer" || !["fixed","inlet","balance"].includes(op.rule)) invalid(id+" 需要水力边及有效规则");
        if (op.rule==="inlet" && !graph.nodes.some(n=>n.type==="input"&&n.id===edge.source)) invalid(id+" 须从一个进水节点发出");
        if (flow_rate!==undefined && (op.rule==="balance" || !Number.isFinite(flow_rate)||flow_rate<0)) invalid(id+" 仅固定泵或常数进水可设非负流量");
        edge.data??={};
        const before=edge.data.flow_rule??"fixed";
        onHydraulicEdit?.(op,{previous:before});
        edge.data.flow_rule=op.rule;
        if (flow_rate!==undefined) edge.data.flow_rate=flow_rate;
        const labels={fixed:"固定流量",inlet:"跟随进水",balance:"恒容水量平衡"};
        notes.push(id+" · "+labels[before]+" → "+labels[op.rule]+(op.rule==="balance"?"":" · "+(edge.data.flow_rate??"未填")+" m³/h"));
        break;
      }
      case "set_quantity_kinds": {
        if (!["project",model.project_id].includes(id) || !["udm","material_balance"].includes(model.model_family))
          invalid("项目计量表需要当前通用建模项目");
        const before = graph.metadata?.quantity_kinds ?? [], fields = componentFields(graph);
        let prior, next;
        try { prior = basisAliases(fields,before); next = basisAliases(fields,op.kinds); }
        catch (e) { invalid(e.message); }
        const used = fields.map(f => f.unit);
        for (const binding of Object.values(model.udm_workspace?.bindings ?? {})) {
          const version = model.udm_workspace.versions.find(v => v.model_id === binding.model_id && v.version === binding.version);
          const d = version?.definition;
          if (d) used.push(...[...d.components,...d.parameters,...(d.definitions ?? [])].map(r => r.unit), ...d.processes.map(r => r.rate_unit).filter(Boolean));
        }
        for (const n of graph.nodes) if (n.forcing)
          used.push(...n.forcing.source.mapping.filter(m => fields.some(f => f.key === m.key)).map(m => m.unit));
        for (const unit of new Set(used)) {
          const a = quantity(unit,"",prior), b = quantity(unit,"",next);
          if (a && (!b || JSON.stringify(a.dims) !== JSON.stringify(b.dims) ||
              Object.keys(a.dims).some(k => k.startsWith("custom:") &&
                prior.registry.kinds.get(k.slice(7)).base_unit !== next.registry.kinds.get(k.slice(7))?.base_unit)))
            invalid("在用单位 " + unit + " 的计量种类或基准单位改变，请先迁移引用");
        }
        for (const n of graph.nodes) if (n.forcing) rescaleSeries(n.forcing,fields,before,op.kinds,Number(n.data.volume ?? 1));
        (graph.metadata ??= {}).quantity_kinds = structuredClone(op.kinds);
        notes.push("项目计量种类 " + op.kinds.map(k => k.label + "（" + k.base_unit + "）").join("、"));
        break;
      }
      case "set_components": {
        if (!["project", model.project_id].includes(id)) invalid("组分操作的目标为当前项目");
        const before = setComponents(model, op.fields);
        let rate_units;
        if (model.model_family === "udm") {
          const registered = componentFields(graph), aliases = basisAliases(registered, graph.metadata?.quantity_kinds);
          rate_units = Object.fromEntries(registered.filter(f=>!isIntensive(f)).map(f => [f.key, rateUnitPreview(f, aliases).unit]));
        }
        onHydraulicEdit?.(op, {prior:{fields:before}, ...(rate_units && {rate_units})});
        notes.push("项目组分 " + before.map(f => f.key).join("、") + " → " + op.fields.map(f => f.key + " (" + f.unit + ")").join("、"));
        break;
      }
      case "migrate_basis": {
        if (model.model_family !== "udm" || !["project",model.project_id].includes(id)) invalid("基准迁移需要当前 UDM 项目");
        const impact = migrateBasis(model, op.mapping);
        onHydraulicEdit?.(op, {impact});
        notes.push(...impact.map(r => r.from + " → " + r.to + " · 初值 " + r.initials.length + " 个节点、" + r.edges.length + " 条边、" + r.bindings.length + " 个绑定"));
        break;
      }
      case "fill_missing_initials": {
        const {node_ids:ids, values} = op;
        if (!["project",model.project_id].includes(id) || !Array.isArray(ids) || !ids.length ||
          new Set(ids).size !== ids.length || ids.some(target => !graph.nodes.some(n => n.id === target)) ||
          !object(values) || !Object.keys(values).length || Object.entries(values).some(([k,v]) =>
            !components(graph).includes(k) || !Number.isFinite(v) || (v < 0 && !intensive(graph.metadata?.component_schema,k)))) invalid("请选择节点并填写有效的组分初值，物料不得为负");
        for (const [key,value] of Object.entries(values)) {
          const f=intensive(graph.metadata?.component_schema,key);
          if (f && rangeError({key,...f},value)) invalid(rangeError({key,...f},value));
        }
        const filled = [];
        for (const row of missingInitials(graph).filter(row => ids.includes(row.node))) {
          const keys = row.components.filter(k => Object.hasOwn(values,k));
          for (const component of keys) apply({kind:"field", object_type:"node", object_id:row.node,
            field:"concentration", component, value:values[component]});
          if (keys.length) filled.push({node:row.node, components:keys});
        }
        if (!filled.length) invalid("所选节点没有对应的缺失初值");
        onHydraulicEdit?.(op, {filled});
        notes.push(...filled.map(r => r.node + " · " + r.components.map(k => k + " = " + values[k] + " " + componentUnit(graph,k)).join("、")));
        break;
      }
      case "set_initials": {
        if (!node || (op.expected_type !== undefined && node.type !== op.expected_type))
          invalid(id + " 的节点类型与初值不匹配");
        if (!object(op.values) || !Object.keys(op.values).length || Object.keys(op.values).length > graphLimits.components ||
            (op.units !== undefined && (!object(op.units) || Object.keys(op.units).length !== Object.keys(op.values).length)))
          invalid(id + " 需要按组分命名的初值");
        if (op.volume !== undefined) {
          if (!Number.isFinite(op.volume) || op.volume <= 0) invalid(id + " 容积须大于零");
          set("volume", op.volume);
        }
        const converted = {};
        for (const [k, v] of Object.entries(op.values)) {
          const target = componentUnit(graph,k), source = op.units?.[k];
          let value = v, supplied = op.units ? (source ?? "") : undefined;
          const cls=intensive(graph.metadata?.component_schema,k);
          if (cls?.quantity==="temperature" && source!==target && ["K","°C"].includes(source) && Number.isFinite(v)) {
            value=convertTemperature(cls,v,source);
            supplied=target;
            converted[k]={value,unit:target};
          } else if (!cls && source && source !== target && graph.metadata?.quantity_kinds?.length) {
            const aliases = basisAliases(componentFields(graph),graph.metadata.quantity_kinds);
            const factor = customConversion(source,target,aliases,Number(node.data.volume ?? (["input","output"].includes(node.type) ? 1 : NaN)));
            if (factor !== null && Number.isFinite(v)) { value = v * factor; supplied = target; converted[k] = {value,unit:target}; }
          }
          notes.push(id + "." + k + "：" + (node.data[k] ?? "未填写") + " → " + (value ?? "未填写") + " " + target);
          set("concentration", value, k, supplied);
        }
        if (Object.keys(converted).length) onHydraulicEdit?.(op,{converted});
        break;
      }
      case "add_node": {
        if (referenceVolume) onHydraulicEdit?.(op,{volume});
        if (!Number.isFinite(volume) || volume <= 0)
          invalid(id + " 容积须大于零");
        const keys = graph.metadata?.authoring_mode === "blank" ? [] : materialComponents(graph);
        apply({ kind: "add_node", id, type, x, y, placement: "auto" });
        set("label", label);
        set("volume", volume);
        for (const k of keys) set("concentration", 0, k);
        const concentrations = keys
          .map((k) => k + " 0 " + componentUnit(graph, k))
          .join("，");
        notes.push(
          "新增节点 " +
            label +
            " (" +
            id +
            "，" +
            type +
            ")，" +
            volume +
            " m³，位置提示 (" +
            x +
            ", " +
            y +
            ")" +
            (concentrations ? "，" + concentrations : ""),
        );
        break;
      }
      case "convert_node":
        apply(op);
        notes.push(id + " 从" + addableNodeLabels.tank + "转换为 " + addableNodeLabels.udm + "，待绑定模型");
        break;
      case "rename_node":
        if (!node) missing("node", id);
        notes.push(
          "重命名 " + id + "：" + (node.data.label ?? "未命名") + " → " + label,
        );
        set("label", label);
        break;
      case "set_zone": {
        const before = zonesOf(graph).find((z) => z.id === id);
        const taken = zonesOf(graph).filter((z) => z.id !== id && z.node_ids.some((n) => op.node_ids?.includes?.(n)));
        if (!apply(op)) invalid("分区 " + id + " 没有变化");
        const after = zonesOf(graph).find((z) => z.id === id);
        notes.push((before ? "修改分区 " : "新增分区 ") + (before && before.label !== after.label ? before.label + " → " : "") + after.label +
          " (" + id + ")：" + after.node_ids.join("、") +
          (taken.length ? "；从 " + taken.map((z) => z.label).join("、") + " 移入" : ""));
        break;
      }
      case "delete_zone": {
        const zone = zonesOf(graph).find((z) => z.id === id);
        apply(op);
        notes.push("解散分区 " + zone.label + " (" + id + ")，节点保留");
        break;
      }
      case "set_composite": {
        const before = compositesOf(graph).find((c) => c.id === id);
        if (!apply({ kind, id, label, unit: op.unit, terms: op.terms })) invalid("合成量 " + id + " 没有变化");
        notes.push((before ? "修改合成量 " : "新增合成量 ") + label + " (" + id + ")：" + compositeFormula(op) + "，" + op.unit);
        break;
      }
      case "delete_composite": {
        const before = compositesOf(graph).find((c) => c.id === id);
        apply(op);
        notes.push("删除合成量 " + before.label + " (" + id + ")");
        break;
      }
      case "set_vocabulary": {
        if (id !== "project") invalid("设定用词使用 id=project");
        const before = wordsOf(graph);
        if (!apply({ kind, preset: op.preset, words: op.words })) invalid("用词没有变化");
        const after = wordsOf(graph);
        const changed = Object.keys(after).filter((k) => after[k] !== before[k]).map((k) => before[k] + " → " + after[k]);
        notes.push("界面用词 · " + presetOf(graph).label + (changed.length ? "：" + changed.join("、") : ""));
        break;
      }
      case "arrange_layout":
        if (id !== "graph") invalid("整理流程图使用 id=graph");
        notes.push("按工艺流向整理节点和汇流端口");
        break;
      case "move_node":
        if (!node) missing("node", id);
        notes.push(
          "移动 " +
            id +
            "：(" +
            node.position.x +
            ", " +
            node.position.y +
            ") → (" +
            x +
            ", " +
            y +
            ")",
        );
        apply({ kind: "move", id, x, y });
        break;
      case "add_transfer_instance":
        apply(op);
        notes.push("新增传质界面 " + id + " · " + source + " → " + target + " · " + op.group);
        break;
      case "set_transfer_definition":
        apply(op);
        notes.push("共享传质定义 " + id + " 影响 " + graph.edges.filter(e => e.data?.kind === "transfer" && e.data.group === id).map(e => e.id).join("、"));
        break;
      case "set_transfer_parameters":
        apply(op);
        notes.push("传质界面 " + id + " · 实例参数 " + JSON.stringify(op.parameters));
        break;
      case "add_transfer":
      case "transfer_formula": {
        apply(op);
        const updated = graph.edges.find(e => e.id === id);
        const affected = graph.edges.filter(e => e.data?.group === updated.data.group).map(e => e.id);
        notes.push("传质 " + endpoints(updated) + " · " + op.component + " = " + op.formula + " g/h · " + affected.join("、"));
        break;
      }
      case "add_edge":
        if (!Number.isFinite(flow_rate) || flow_rate < 0)
          invalid(id + " 流量须为非负数");
        apply({ kind: "connect", id, source, target });
        apply({
          kind: "field",
          object_type: "edge",
          object_id: id,
          field: "flow_rate",
          value: flow_rate,
        });
        notes.push(
          "新增连线 " +
            id +
            "：" +
            source +
            " → " +
            target +
            "，" +
            flow_rate +
            " m³/h，默认 a=1、b=0",
        );
        break;
      case "reconnect_edge": {
        if (!edge) missing("edge", id);
        const before = endpoints(edge);
        apply({ kind: "reconnect", id, source, target });
        notes.push(
          "改接 " +
            id +
            "：" +
            before +
            " 改为 " +
            endpoints(edge) +
            (edge.data?.kind === "transfer" ? "，保留传质定义和实例参数" : "，保留流量和浓度变换"),
        );
        break;
      }
      case "delete_edge":
      case "delete_node": {
        const isNode = kind === "delete_node";
        const removed = isNode
          ? graph.edges.filter((e) => e.source === id || e.target === id)
          : edge
            ? [edge]
            : [];
        if (isNode && node)
          notes.push("删除节点 " + (node.data.label ?? "") + " (" + id + ")");
        for (const e of removed) {
          notes.push("删除连线 " + e.id + "：" + endpoints(e));
          for (const [i, segment] of (Array.isArray(
            graph.metadata?.timeSegments,
          )
            ? graph.metadata.timeSegments
            : []
          ).entries()) {
            if (
              ["edgeOverrides", "edge_overrides"].some(
                (k) => segment?.[k] && Object.hasOwn(segment[k], e.id),
              )
            )
              notes.push(
                "删除时段 " +
                  (segment.id ?? i + 1) +
                  " 中 " +
                  e.id +
                  " 的覆盖参数",
              );
          }
        }
        apply({ kind: "delete", object_type: isNode ? "node" : "edge", id });
        break;
      }
    }
  }
  return notes;
}
