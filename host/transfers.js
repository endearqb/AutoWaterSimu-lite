import { intensive } from "../shared/intensive.js";
import validators from "../lib/contracts.cjs";
import { Fault, components, object, ownValue } from "../shared/document.js";

export function compileTransfers(graph) {
  const groups = graph.metadata?.transfer_groups ?? {};
  const fail = message => { throw new Fault("INVALID_TRANSFER", 422, message); };
  if (!object(groups) || Object.keys(groups).length > 64) fail("传质定义须为最多 64 组的对象");
  const nodes = new Map(graph.nodes.map(n => [n.id, n.type]));
  const keys = components(graph).filter(k=>!intensive(graph.metadata?.component_schema,k));
  const instances = new Map();
  for (const edge of graph.edges) {
    const d = edge.data;
    if (d?.kind !== "transfer") continue;
    if (!ownValue(groups, d.group) || !object(d.parameters) ||
        Object.keys(d).some(k => !["kind", "parameters", "group", "label"].includes(k)))
      fail(edge.id + " 需要有效的传质定义与实例参数");
    const from = nodes.get(edge.source), to = nodes.get(edge.target);
    const boundary = type => ["input","output"].includes(type);
    const fixed = groups[d.group].boundary_exchange === "fixed_reservoir";
    const allowed = fixed ? (from === "input" && !boundary(to)) || (!boundary(from) && to === "output") :
      !boundary(from) && !boundary(to);
    if (!from || !to || edge.source === edge.target || !allowed)
      fail(edge.id + (fixed ? " 定值边界端点方向无效" : " 需要两个不同的内部节点"));
    if (!instances.has(d.group)) instances.set(d.group, []);
    instances.get(d.group).push({edge_id:edge.id, source_node_id:edge.source,
      target_node_id:edge.target, parameters:d.parameters});
  }
  return Object.entries(groups).map(([id, definition]) => {
    if (!object(definition) || Object.hasOwn(definition,"edges") || Object.hasOwn(definition,"group_id"))
      fail(id + " 的传质定义无效");
    const group = {...definition, group_id:id, edges:instances.get(id) ?? []};
    try { validators.validateContract("formula_transfer", group); }
    catch (err) { fail(id + " · " + err.message); }
    for (const [name, binding] of Object.entries(group.bindings)) {
      if (!["source","target"].includes(binding.at) && !nodes.has(binding.at))
        fail(id + ".bindings." + name + ".at · 绑定节点 " + binding.at + " 不存在");
      for (const k of Object.keys(binding.weights)) if (!keys.includes(k)) fail(id + ".bindings." + name + ".weights." + k + " · 未登记物料组分（强度量不参与传质）");
    }
    for (const k of Object.keys(group.flux_g_h)) if (!keys.includes(k)) fail(id + ".flux_g_h." + k + " · 未登记物料组分（强度量不参与传质）");
    for (const e of group.edges) {
      for (const k of group.edge_parameters)
        if (!Object.hasOwn(e.parameters, k)) fail(e.edge_id + ".parameters." + k + " · 缺少实例参数");
      for (const k of Object.keys(e.parameters))
        if (!group.edge_parameters.includes(k)) fail(e.edge_id + ".parameters." + k + " · 实例参数未声明");
    }
    return group;
  });
}
