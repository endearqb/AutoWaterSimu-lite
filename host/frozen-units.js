import { intensive, materialKeys } from "../shared/intensive.js";
import { Fault } from "../shared/fault.js";
import { componentFields } from "../shared/document.js";
import { basisAliases, basisKey, customMeasure, projectConcentration } from "../shared/udm-units.js";

export function requireMaterial(payload,key) {
  if (typeof key==="string" && intensive(payload.component_schema,key))
    throw new Fault("INVALID_QUERY",422,key+" 为强度量，可读数或统计时间窗，不参与物料核算");
}
export function materialSelection(payload,component) {
  const components=materialKeys(payload.component_schema);
  if (component !== undefined) requireMaterial(payload,component);
  if (!components.length) throw new Fault("INVALID_QUERY",422,"本次运行只有强度量，没有可核算的物料");
  return components;
}
export function frozenUnit(payload, key) {
  return payload.component_schema.units?.[key] ?? payload.component_schema.unit ?? "mg/L";
}

// Unit descriptors belong to the frozen input. Cache per immutable run payload
// because a curve can read hundreds of thousands of saved points.
const runMeasures = new WeakMap();
export function frozenMeasure(payload, key) {
  const schema = payload.component_schema;
  if (!schema.quantity_kinds?.length || intensive(schema,key)) return null;
  if (!runMeasures.has(payload)) {
    const aliases = basisAliases([],schema.quantity_kinds);
    runMeasures.set(payload,new Map(schema.components.map(k => [k,customMeasure(frozenUnit(payload,k),aliases)])));
  }
  return runMeasures.get(payload).get(key);
}

function basisSources({ nodes, edges }, selection) {
  // A frame uses one concentration scale for every pool.
  if (!selection) return nodes.filter(n => n.node_type === "tank" || n.node_type === "udm");
  const ids = new Set(selection.boundary.map(e => e.source_node_id));
  if (selection.metric === "transfer") ids.add(selection.boundary[0].target_node_id);
  if (selection.metric === "node") {
    if (selection.nodeType === "input" || selection.nodeType === "output") {
      for (const edge of edges) {
        if (edge.source_node_id === selection.object_id) ids.add(edge.target_node_id);
        if (edge.target_node_id === selection.object_id) ids.add(edge.source_node_id);
      }
    } else {
      ids.add(selection.object_id);
    }
  }
  return nodes.filter(n => ids.has(n.node_id));
}

export function frozenBasis(data, component, selection) {
  const cls=intensive(data.job.payload.component_schema,component);
  if (cls) return "intensive:"+cls.quantity;
  const native = frozenMeasure(data.job.payload,component);
  if (native) return native.kind.key;
  const nodes = basisSources(data.job.payload, selection);
  const fields = data.model.editor ? componentFields(data.model.editor) : [];
  let aliases;
  try { aliases=basisAliases(fields); } catch { return null; }
  const bases = new Set();
  if (!nodes.length || nodes.some(n => n.node_type !== "udm")) {
    const field = fields.find(f => f.key === component);
    bases.add(field && projectConcentration(field,{aliases}).basis);
  }
  for (const n of nodes) {
    if (n.node_type !== "udm") continue;
    const local = n.udm_variable_bindings?.find(v => v.canonical_var === component)?.local_var;
    const bound = n.udm_model_snapshot?.components?.find(c => c.name === local);
    bases.add(basisKey(bound?.basis,aliases));
  }
  return bases.size === 1 ? bases.values().next().value : null;
}
