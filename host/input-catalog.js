import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import catalog from "../lib/input-catalog.json" with { type: "json" };
import { Fault } from "../shared/document.js";

const items = catalog.entries;
export const catalogIndex = items.map(({ id, kind, label, type }) => ({ id, kind, label, ...(type ? { type } : {}) }));
export function catalogEntry(id) {
  const item = items.find(entry => entry.id === id);
  if (!item) throw new Fault("UNKNOWN_CATALOG_ENTRY", 422, "请选择目录中已登记的条目");
  return { ...structuredClone(item), version: catalog.version, source: catalog.source, source_sha256: catalog.source_sha256 };
}

export function catalogForcing(entry) {
  if (entry.kind!=="forcing") throw new Fault("INVALID_CATALOG_TARGET",422,"请选择进水时间序列");
  const bytes=readFileSync(new URL("../lib/inflows/"+entry.filename,import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex")!==entry.file_sha256)
    throw new Fault("INVALID_FORCING",422,entry.filename+" 文件摘要与目录不符");
  return {name:entry.filename,text:bytes.toString("utf8"),mapping:entry.mapping,interval_h:entry.interval_h};
}

// Freeze catalog data as ordinary project edits before the proposal is shown.
export function resolveCatalog(topology, projectId) {
  const sources = [];
  const edits = topology.flatMap(op => {
    if (op?.kind !== "apply_catalog") return [op];
    const entry = catalogEntry(op.entry_id);
    const keys = ["kind", "id", "entry_id", ...(entry.kind === "transfer" ? ["source", "target", "group", "parameters", "roles"] : ["target_ids"])];
    if (Object.keys(op).some(k => !keys.includes(k))) throw new Fault("INVALID_TOPOLOGY", 422, "目录操作含未知字段");
    sources.push({ entry_id: entry.id, label: entry.label, version: entry.version, source: entry.source,
      source_sha256: entry.source_sha256, entry_sha256: entry.entry_sha256 });
    if (entry.kind === "forcing") {
      if (op.target_ids !== undefined) throw new Fault("INVALID_CATALOG_TARGET",422,"进水时间序列需要一个进水节点");
      return [{kind:"import_forcing",id:op.id,file:catalogForcing(entry)}];
    }
    if (entry.kind === "transfer") {
      const definition = entry.definition;
      const named = new Set(Object.values(definition.bindings).map(b => b.at).filter(at => !["source","target"].includes(at)));
      const roles = op.roles ?? {};
      if (!roles || typeof roles !== "object" || Array.isArray(roles) || Object.keys(roles).length !== named.size ||
          [...named].some(k => !Object.hasOwn(roles, k) || typeof roles[k] !== "string" || !roles[k] || ["source","target"].includes(roles[k])))
        throw new Fault("INVALID_CATALOG_TARGET", 422, "请为命名绑定选择实际节点 · " + [...named].join("、"));
      for (const bind of Object.values(definition.bindings)) if (named.has(bind.at)) bind.at = roles[bind.at];
      return [{ kind:"add_transfer_instance", id:op.id, source:op.source, target:op.target, group:op.group,
        parameters:op.parameters, definition, ...(entry.display ? { display: entry.display } : {}) }];
    }
    if (entry.kind === "components" && [projectId, "project"].includes(op.id) && op.target_ids === undefined)
      return [{ kind: "set_components", id: "project", fields: entry.fields }];
    if (entry.kind !== "initials") throw new Fault("INVALID_CATALOG_TARGET", 422, "支持将组分表应用到项目、初值应用到节点、传质定义应用到界面");
    const ids = op.target_ids === undefined ? [op.id] : op.target_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 32 || new Set(ids).size !== ids.length)
      throw new Fault("INVALID_CATALOG_TARGET", 422, "初值需要 1–32 个不同的节点 ID");
    return ids.map(id => ({ kind: "set_initials", id, expected_type: entry.type, volume: entry.volume,
      values: entry.concentrations, units: entry.units }));
  });
  return { edits, sources };
}
