import { createHash } from "node:crypto";
import { Fault } from "../shared/document.js";

// Read one original saving point from a source already checked by verifySaved.
export function savedPoint({ record, job, artifact, series }, index) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= series.timestamps.length)
    throw new Fault("INVALID_SAVE_POINT", 422, "保存点索引超出父运行的时间轴");
  const components = job.payload.component_schema.components;
  const nodes = job.payload.nodes.map(({ node_id, node_type }) => {
    const row = series.node_data[node_id];
    return { id: node_id, type: node_type, volume: row.volume[index],
      concentrations: Object.fromEntries(components.map(key => [key, row[key][index]])) };
  });
  // Match the existing weather seed digest, including the original boundary samples.
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id, "en"))
    .map(n => [n.id, n.volume, ...components.map(k => n.concentrations[k])]);
  const state_sha256 = createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
  return { nodes, components, seed: { state_sha256, run_id: record.run_id, revision: record.source_revision,
    index, time_h: series.timestamps[index], job_sha256: record.job_sha256,
    model_sha256: record.model_sha256, artifact_sha256: artifact.checksum } };
}
