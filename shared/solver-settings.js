export const runSeconds = Object.freeze({default:600, max:600});
// The legacy method keeps the original Torch worker contract for saved projects.
export const defaults = { hours: 4, steps_per_hour: 60, solver_method: "scipy_solver", tolerance: 1e-6 };
// Every reactor binds the full project vector, including states used only in another unit.
export const graphLimits = Object.freeze({ nodes: 128, edges: 256, components: 128 });
export const udmDraftKiB = 256;
export const maxSavedValues = 2_560_000;
export const durationLimit = family => ["udm", "bsm1_open_steady"].includes(family) ? 8760 : 720;
export const methods = ["scipy_solver", "bdf_sparse", "lsoda"];
export function defaultSettings(family) {
  return family === "udm" ? { ...defaults, solver_method: "bdf_sparse" } : defaults;
}
export function outputValues(nodes, components, edges, groups, points) {
  return points * (nodes * (components + 1) + edges + groups.reduce(
    (sum, group) => sum + group.edges.length * Object.keys(group.flux_g_h).length, 0));
}
