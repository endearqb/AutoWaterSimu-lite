import { components, Fault } from "../shared/document.js";
import { defaultSettings, durationLimit, graphLimits, maxSavedValues, outputValues } from "../shared/solver-settings.js";
import { plant } from "./bsm1.js";
import { compileTransfers } from "./transfers.js";

export function graphCapacity(model, plan = {}) {
  const g = model.editor, family = model.model_family;
  const preset = family === "bsm1_open_steady" ? plant.parameters : defaultSettings(family);
  const settings = {...preset, ...g.metadata?.calculationParameters};
  for (const [key,value] of Object.entries(plan)) {
    if (key === "hours" ? !Number.isFinite(value) || value <= 0 : !Number.isSafeInteger(value) || value < 0)
      throw new Fault("INVALID_INPUT",422,"容量预估参数无效 · " + key);
  }
  const hours = Number(plan.hours ?? settings.hours), steps = Number(plan.steps_per_hour ?? settings.steps_per_hour);
  const intervals = hours * steps;
  const validSteps = Number.isSafeInteger(steps) && steps > 0;
  const points = validSteps && Number.isSafeInteger(intervals) && intervals > 0 ? intervals + 1 : null;
  const groups = compileTransfers(g);
  const nodes = plan.nodes ?? g.nodes.length, edges = plan.edges ?? g.edges.length;
  const transfers = g.edges.filter(e => e.data?.kind === "transfer").length;
  const hydraulic = edges - (plan.transfer_edges ?? transfers);
  if (hydraulic < 0) throw new Fault("INVALID_INPUT",422,"计划总边数少于传质边数");
  const keys = plan.components ?? components(g).length;
  const flux = plan.transfer_values_per_point ?? outputValues(0,0,0,groups,1);
  if (plan.transfer_edges !== undefined && plan.transfer_edges !== transfers && plan.transfer_values_per_point === undefined)
    throw new Fault("INVALID_INPUT",422,"计划传质边数改变时请提供每个保存点的通量数 transfer_values_per_point");
  const transferEdges = edges - hydraulic;
  if (flux < transferEdges || (!transferEdges && flux))
    throw new Fault("INVALID_INPUT",422,"每条传质边每个保存点至少保存一个通量，零条传质边的通量数为零");
  const perPoint = outputValues(nodes,keys,hydraulic,[],1) + flux;
  const values = points === null ? null : points * perPoint;
  const limits = {...graphLimits, hours:durationLimit(family), saved_values:maxSavedValues};
  const storagePoints = perPoint ? Math.floor(limits.saved_values/perPoint) : Infinity;
  const maxPoints = validSteps ? Math.min(storagePoints,limits.hours*steps+1) : null;
  return {nodes,edges,components:keys,transfer_edges:transferEdges,transfer_values_per_point:flux,
    settings:{hours,steps_per_hour:steps,solver_method:settings.solver_method,
      tolerance:Number(settings.tolerance),
      ...(settings.max_step_h!=null && {max_step_h:Number(settings.max_step_h)})},
    save_points:points,saved_values:values,limits:{...limits,save_points:maxPoints},
    within_budget:nodes <= limits.nodes && edges <= limits.edges && keys <= limits.components && hours <= limits.hours &&
      values !== null && values <= limits.saved_values};
}
