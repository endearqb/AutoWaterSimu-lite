import { isDeepStrictEqual } from "node:util";
import { intensive, lowerLimit } from "../shared/intensive.js";
import { Fault } from "../shared/fault.js";

function requireValid(ok) {
  if (!ok) throw new Fault("ARTIFACT_INVALID", 422, "数值异常位置或积分记录与冻结输入不符");
}

// Both the run drawer and aw_run use only this verified projection.
export function verifyDiagnostics(job, result) {
  const { nodes, parameters, component_schema: schema } = job.payload;
  const { numerical_issue: issue, grid_accuracy: grid, nfev, solver_method } = result.summary;
  const success = result.status === "succeeded";
  function location(point, tolerance) {
    const volume = point.component === null;
    const field = volume ? undefined : intensive(schema,point.component);
    requireValid(nodes.some(n => n.node_id === point.node_id) &&
      (volume || schema.components.includes(point.component)) &&
      point.unit === (volume ? "m³" : field?.unit ?? schema.units?.[point.component] ?? schema.unit) &&
      point.time_h <= parameters.hours && Math.abs(point.index - point.time_h * parameters.steps_per_hour) < 1e-7 &&
      (point.kind === "nonfinite" ? typeof point.value === "string" && point.threshold === null :
       Number.isFinite(point.value) && (volume ? point.kind === "nonpositive_volume" && point.threshold === 0 && point.value <= 0 :
       field ? (point.kind === "above_range" && point.threshold === field.range?.max && point.value > point.threshold ||
         point.kind === "below_range" && point.threshold === lowerLimit(field) && point.value < point.threshold) :
       point.kind === "negative_concentration" && (point.threshold === -Math.max(10 * tolerance, 1e-9) ||
        (!job.metadata?.grid_accuracy && parameters.solver_method === "bdf_sparse" && !grid && point.threshold < 0)) && point.value < point.threshold)));
  }
  if (issue) {
    requireValid(result.status === "failed");
    location(issue, grid?.local_tolerance ?? parameters.tolerance);
  }
  const rounds = grid?.attempts;
  if (!rounds) {
    // v0.2.1 stored only the aggregate. Never synthesize individual measurements.
    requireValid(!job.metadata?.grid_accuracy || !success && !grid);
    return undefined;
  }
  const tol = parameters.tolerance, minimum = 100 * Number.EPSILON;
  const last = rounds.at(-1);
  requireValid(parameters.solver_method === "bdf_sparse" && solver_method === "BDF" &&
    grid.requested_atol === tol && grid.requested_rtol === tol && grid.local_tolerance === last.tolerance &&
    grid.refinements === rounds.length - 1 && grid.nfev === nfev && nfev === rounds.reduce((s,r) => s + r.nfev, 0) &&
    !!grid.reason && success === (grid.reason === "converged") &&
    isDeepStrictEqual(grid.first_discarded, rounds.find(r => r.status === "discarded")?.issue));
  let expected = Math.max(tol, minimum);
  for (const [i, r] of rounds.entries()) {
    requireValid(r.tolerance === expected && (i === 0 || r.tolerance < rounds[i-1].tolerance));
    expected = Math.max(expected / 10, minimum);
    if (r.issue) location(r.issue, r.tolerance);
    if (r.status === "discarded") {
      requireValid(r.issue?.kind === "negative_concentration" && r.issue.index > 0 && i <= 4 && r !== last);
    } else if (r.status === "failed") {
      requireValid(!success && r === last && isDeepStrictEqual(issue, r.issue));
    } else {
      requireValid(!r.issue && r.nfev > 0);
    }
    const pair = r.status === "valid" && rounds[i-1]?.status === "valid";
    requireValid(pair === (r.max_grid_fraction !== undefined) || (r === last && grid.reason === "invalid_error"));
    if (r.max_grid_fraction <= 1) requireValid(r === last && success);
  }
  if (success) requireValid(last.max_grid_fraction <= 1 && grid.max_grid_fraction === last.max_grid_fraction);
  else {
    requireValid((grid.reason === "invalid_state") === !!issue && isDeepStrictEqual(issue, last.issue));
    requireValid(last.status === (["invalid_state","integration_failed"].includes(grid.reason) ? "failed" : "valid"));
    if (grid.reason === "precision_limit") requireValid(last.tolerance === minimum);
    if (grid.reason === "refinement_limit") requireValid(rounds.length === 7);
  }
  return grid;
}
