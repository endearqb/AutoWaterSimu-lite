// Package the editable graph, its reference kinetics and the independent IWA comparison data.
import fs from "node:fs";
import { createHash } from "node:crypto";

const source = fs.readFileSync(new URL("./core/cases/bsm1_open_steady.json", import.meta.url));
const plant = JSON.parse(source);
const referenceBytes = fs.readFileSync(new URL("./core/cases/bsm1_open_reference.json", import.meta.url));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const labels = { feed: "原水", effluent: "上清出水", waste: "剩余污泥" };
const locations = { feed: [0, -106], effluent: [280, -106], waste: [280, 948] };
const nodes = plant.nodes.map(({ node_id: id, node_type: type, initial_volume, initial_concentrations }) => {
  let label = labels[id], xy = locations[id];
  const ordinal = Number(id.slice(1));
  if (type === "udm") {
    label = id + (ordinal <= 2 ? " 缺氧" : " 好氧");
    xy = [0, 42 + (ordinal - 1) * 97];
  }
  if (type === "tank") {
    label = id + ({ 1: " 顶层", 5: " 进泥层", 10: " 底层" }[ordinal] ?? "");
    xy = [280, 62 + (ordinal - 1) * 92];
  }
  return { id, type, position: { x: xy[0], y: xy[1] }, data: { label, volume: initial_volume, ...initial_concentrations } };
});
const portsById = {
  in: ["bottom-source", "top-target"],
  internal: ["left-source", "left-target"],
  RAS: ["left-source", "right-target"],
  discharge: ["top-source", "bottom-target"],
  WAS: ["bottom-source", "top-target"],
};
const edges = plant.edges.map(({ edge_id: id, source_node_id: source, target_node_id: target, flow_rate }) => {
  let ports = id.startsWith("bio_") ? ["bottom-source", "top-target"] : portsById[id];
  if (source.startsWith("L") && target.startsWith("L")) {
    ports = Number(source.slice(1)) < Number(target.slice(1))
      ? ["bottom-source", "top-target"] : ["top-source", "bottom-target"];
  }
  return { id, source, target, ...(ports && { sourceHandle: ports[0], targetHandle: ports[1] }), data: { flow_rate } };
});
const [group] = plant.formula_transfers;
const { edges: settling, ...definition } = group;
// Names a person reads in proposals and run reviews; kept beside the definition, never compiled.
const settlingDisplay = {
  label: "Takács 二沉池沉降",
  names: { area: "沉淀池面积", v0: "最大沉降速度", vmax: "最大实际沉降速度", rh: "阻碍沉降参数", rp: "絮凝沉降参数",
    fns: "不可沉降比例", xt: "阈值浓度", above_feed: "进料层位置", Xu: "上层固体浓度", Xd: "下层固体浓度",
    Xin: "进泥固体浓度", F: "颗粒通量" },
  units: { area: "m²", v0: "m/h", vmax: "m/h", rh: "m³/g", rp: "m³/g", xt: "g/m³" },
  values: { above_feed: { 1: "进料层以上", 0: "进料层及以下" } },
};
for (const { edge_id: id, source_node_id: source, target_node_id: target, parameters } of settling) {
  edges.push({ id, source, target, sourceHandle: "bottom-source", targetHandle: "top-target",
    data: { kind: "transfer", group: "takacs", parameters } });
}
const graph = {
  schema_version: "canvas_graph.v1", graph_id: plant.process_graph_id, name: "标准 BSM1 五池流程",
  nodes, edges, metadata: {
    template_source: "bsm1_open_flow", reference: plant.metadata.reference,
    case_sha256: sha(source), calculationParameters: plant.parameters,
    component_schema: { components: plant.component_schema.components, unit: "mg/L" },
    customParameters: [{ name: "S_ALK", unit: "mol HCO₃⁻/m³" }],
    transfer_groups: { takacs: definition }, transfer_display: { takacs: settlingDisplay },
  },
};
fs.writeFileSync(new URL("./lib/bsm1-flow.json", import.meta.url), JSON.stringify(graph, null, 2) + "\n");
fs.writeFileSync(new URL("./lib/bsm1-steady.json", import.meta.url), JSON.stringify({
  plant, reference: JSON.parse(referenceBytes), case_sha256: sha(source), reference_sha256: sha(referenceBytes),
}) + "\n");

const reactor = plant.nodes.find(n => n.node_type === "udm");
const { group_id, ...fluxDefinition } = definition;
const basis = { S_O: "O₂", S_NH: "N", S_NO: "N", S_ND: "N", X_ND: "N", S_ALK: "HCO₃⁻" };
const fields = plant.component_schema.components.map(key => {
  const b = basis[key] ?? "COD";
  return { key, label: key, basis: b, unit: key === "S_ALK" ? "mol HCO₃⁻/m³" : "mg " + b + "/L" };
});
const kinetics = JSON.parse(fs.readFileSync(new URL("./core/cases/bsm1_asm1_units.json", import.meta.url)));
const asmCandidate = {
  schema_version: "udm_draft.v2", name: "ASM1 · 开环曝气", description: plant.metadata.reference,
  time_conversion: "compile_to_hours", conserve_mass: false,
  components: fields.map(f => ({name:f.key, canonical:f.key, unit:f.unit, basis:f.basis})),
  parameters: [...Object.entries(reactor.udm_parameter_values).map(([name, default_value]) =>
    ({name, default_value, unit:kinetics.parameter_units[name]})), ...kinetics.constants].map(p => ({...p, source:"IWA BSM1 · ASM1"})),
  processes: kinetics.processes, definitions: kinetics.definitions,
};
const items = [
  { id: "bsm1.components", kind: "components", label: "BSM1 · 13 个组分", fields },
  ...plant.nodes.map(n => ({ id: "bsm1.initial." + n.node_id, kind: "initials", label: "BSM1 · " + n.node_id,
    type: n.node_type, volume: n.initial_volume, volume_unit: "m³", concentrations: n.initial_concentrations,
    units: Object.fromEntries(fields.map(f => [f.key, f.unit])) })),
  { id: "bsm1.hydraulics", kind: "hydraulics", label: "BSM1 · 稳态水量", unit: "m³/h", edges: plant.edges },
  { id: "bsm1.asm1", kind: "reaction", label: "BSM1 · ASM1 过程",
    candidate: asmCandidate, profiles:Object.fromEntries(plant.nodes.filter(n => n.node_type === "udm")
      .map(n => [n.node_id, {kla_h:n.udm_parameter_values.kla_h}])),
    processes: reactor.udm_processes, definitions: reactor.udm_definitions, parameters: reactor.udm_parameter_values },
  { id: "bsm1.takacs", kind: "transfer", label: "BSM1 · Takács 沉降", unit: "g/h", group_id, definition: fluxDefinition,
    display: settlingDisplay, instance_parameters: settling.map(e => ({ id: e.edge_id, parameters: e.parameters })) },
];
const inflows = new URL("./lib/inflows/", import.meta.url);
fs.mkdirSync(inflows, {recursive:true});
for (const [key, label, file] of [["dry","旱天","Inf_dry_2006.txt"],["rain","雨天","Inf_rain_2006.txt"],["storm","暴雨","Inf_strm_2006.txt"]]) {
  const bytes=fs.readFileSync(new URL("./core/cases/"+file,import.meta.url));
  const names=bytes.toString("utf8").split(/\r?\n/,1)[0].trim().split(/\s+/);
  if (names.length!==15) throw Error(file+" 进水列数有误");
  fs.writeFileSync(new URL(file,inflows),bytes);
  items.push({id:"bsm1.inflow."+key,kind:"forcing",label:"IWA · "+label,filename:file,file_sha256:sha(bytes),
    columns:names,interval_h:0.25,mapping:[{key:"time",column:names[0],unit:"d"},{key:"flow",column:names.at(-1),unit:"m³/d"},
      ...fields.map((f,i)=>({key:f.key,column:names[i+1],unit:f.key==="S_ALK"?f.unit:"g "+f.basis+"/m³"}))]});
}
fs.writeFileSync(new URL("./lib/input-catalog.json", import.meta.url), JSON.stringify({
  version: 1, source: plant.metadata.reference, source_sha256: sha(source), entries: items.map(entry => ({ ...entry,
    entry_sha256: sha(JSON.stringify(entry)) })),
}) + "\n");

const coreFile = name => fs.readFileSync(new URL("./core/" + name, import.meta.url));
const evaluation = JSON.parse(coreFile("results/bsm1_weather.json"));
const dryAudit = JSON.parse(coreFile("results/bsm1_dry.json"));
const dryInput = coreFile("cases/Inf_dry_2006.txt").toString().replaceAll("\r\n", "\n");
const refCsv = coreFile("results/bsm1_dry_effluent_reference.csv").toString().replaceAll("\r\n", "\n");
if (sha(dryInput) !== dryAudit.sha256.input || sha(source) !== dryAudit.sha256.model ||
    sha(refCsv) !== "2b972f5510156aecc43b7a240886f0fac57c3b850928b4d177d814f7a02b2496" ||
    sha(coreFile("results/bsm1_dry_reference.npz")) !== dryAudit.sha256.reference)
  throw Error("标准 BSM1 旱天输入或独立参考曲线摘要错误");
function samples(text, separator, width, hourScale) {
  const rows = text.trim().split("\n").slice(1).map(line => line.trim().split(separator).map(Number));
  if (rows.length !== 1345 || rows.some((r, i) => r.length !== width || Math.abs(r[0] * hourScale - i / 4) > 2e-7 ||
      r.some(x => !Number.isFinite(x) || x < 0))) throw Error("BSM1 天气序列的时间轴、数值或列数错误");
  return rows.map(row => row.slice(1));
}
fs.writeFileSync(new URL("./lib/bsm1-dry.json", import.meta.url), JSON.stringify({
  forcing: samples(dryInput, /\s+/, 15, 24), forcing_sha256: dryAudit.sha256.input,
  forcing_source: "https://iwa-mia.org/wp-content/uploads/2019/04/Inf_dry_2006.txt",
  reference: samples(refCsv, ",", 3, 1), reference_sha256: dryAudit.sha256.reference,
  reference_seed_sha256: dryAudit.sha256.day100, reference_source: dryAudit.sources.release,
  published_week: {nh:evaluation.cases.dry.weekly_effluent.published.S_NH, tss:evaluation.cases.dry.weekly_effluent.published.TSS, source:evaluation.source},
  reference_c_sha256: dryAudit.sources.c_sha256, atol: dryAudit.oracle_atol, rtol: dryAudit.oracle_rtol,
}) + "\n");

const branchAudit = JSON.parse(coreFile("results/bsm1_branch_reference.json"));
if (branchAudit.case_sha256 !== sha(source) || branchAudit.day100_sha256 !== dryAudit.sha256.day100 ||
    branchAudit.dry_forcing_sha256 !== dryAudit.sha256.input || branchAudit.source !== dryAudit.sources.release ||
    Object.entries(dryAudit.sources.c_sha256).some(([key, hash]) => branchAudit.c_sha256[key] !== hash))
  throw Error("雨天与暴雨参考曲线的模型或旱天预运行来源不匹配");
const branches = {};
for (const [key, fileKey] of [["rain", "rain"], ["storm", "strm"]]) {
  const file = "Inf_" + fileKey + "_2006.txt";
  const inflow = coreFile("cases/" + file).toString().replaceAll("\r\n", "\n");
  const csv = coreFile("results/bsm1_" + key + "_effluent_reference.csv").toString().replaceAll("\r\n", "\n");
  const provenance = branchAudit.cases[key];
  if (sha(inflow) !== provenance.forcing_sha256 || sha(inflow) !== evaluation.input_sha256[fileKey] || sha(csv) !== provenance.csv_sha256)
    throw Error(file + " 或对应的 IWA C 参考曲线摘要错误");
  branches[key] = {
    forcing: samples(inflow, /\s+/, 15, 24), forcing_sha256: provenance.forcing_sha256,
    forcing_source: "https://iwa-mia.org/wp-content/uploads/2019/04/" + file,
    reference: samples(csv, ",", 3, 1), reference_sha256: provenance.csv_sha256,
    reference_seed_sha256: branchAudit.dry_end_state_sha256, reference_source: branchAudit.source,
    published_week: { nh: evaluation.cases[fileKey].weekly_effluent.published.S_NH,
      tss: evaluation.cases[fileKey].weekly_effluent.published.TSS, source: evaluation.source },
    reference_c_sha256: branchAudit.c_sha256, atol: dryAudit.oracle_atol, rtol: dryAudit.oracle_rtol,
  };
}
fs.writeFileSync(new URL("./lib/bsm1-branches.json", import.meta.url), JSON.stringify(branches) + "\n");
