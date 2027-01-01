// Public entry for saved projects. The ordinary compiler is also usable on its own.
export { jobType } from "./compile-job.js";
export { defaults } from "../shared/solver-settings.js";
export { buildProjectJob as buildJob } from "./project-job.js";

// Preflight and backup verification must agree on the numerical checks promised by a job.
export function needsTransportChecks(payload) {
  const p = payload.parameters;
  return !!payload.component_schema?.quantity_classes || p.solver_method !== "scipy_solver" || p.max_step_h !== undefined ||
    !!payload.hydraulics || !!payload.formula_transfers?.length || payload.nodes.some(n=>n.volume_mode === "variable");
}

export function solverMetadata(family, payload) {
  const p = payload.parameters;
  const standardPlant = family === "bsm1_open_steady";
  const bdf = p.solver_method === "bdf_sparse";
  return {
    device:"cpu", dtype:"float64", solver:standardPlant || bdf ? "BDF" : "LSODA",
    ...(!standardPlant && bdf && {grid_accuracy:1}),
    rtol:p.tolerance, atol:p.tolerance,
    ...(["udm","material_balance"].includes(family) && needsTransportChecks(payload) &&
      {transport_audit:1,max_step_h:p.max_step_h ?? null}),
  };
}
