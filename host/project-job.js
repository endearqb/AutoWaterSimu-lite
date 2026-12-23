import { requireOpenLoop } from "../shared/document.js";
import { compileJob } from "./compile-job.js";
import { alkalinityUnit, bsm1Kinetics, bsm1Metadata, plant, validateBsm1 } from "./bsm1.js";

// Only installed legacy template projects own an implicit kinetic definition.
export function buildProjectJob(model, options) {
  requireOpenLoop(model);
  if (model.model_family !== "bsm1_open_steady") return compileJob(model, options);
  validateBsm1(model.editor);
  const built = compileJob(model, options, {
    family: "udm", defaults: plant.parameters, schemaId: "bsm1_asm1_13.v1",
    reactor: (_model, id) => bsm1Kinetics(id), metadataKeys: ["case_sha256", "reference"],
    allowedUnit: (key, unit) => unit === (key === "S_ALK" ? alkalinityUnit : "mg/L"),
    units: { S_ALK: alkalinityUnit },
  });
  built.job.payload.metadata = bsm1Metadata(built.job.payload);
  return built;
}
