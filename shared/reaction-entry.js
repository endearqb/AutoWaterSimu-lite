import { Fault } from "./document.js";

export function reactionCandidate(entry, profile) {
  if (entry?.kind !== "reaction" || !entry.candidate || !Object.hasOwn(entry.profiles, profile))
    throw new Fault("INVALID_CATALOG_TARGET", 422, "请选择反应定义及其参数工况");
  const c = structuredClone(entry.candidate);
  const overrides = entry.profiles[profile];
  for (const p of c.parameters) p.override = Object.hasOwn(overrides, p.name) ? overrides[p.name] : null;
  return c;
}
