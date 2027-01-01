import { parentPort } from "node:worker_threads";
import { isDeepStrictEqual } from "node:util";
import { Fault } from "../shared/fault.js";
import { readMetrics } from "./batch-metrics.js";
import { readResult } from "./results.js";
import { waterPoint, massPoint } from "./engineering.js";
import { sankeyPoint } from "./result-sankey.js";
import { checkLink } from "./continuation-check.js";
import { applyContinuation, continuationPoint } from "./continuation.js";
import { weatherAssessment } from "./weather-assessment.js";
import { prepareWeather } from "./bsm1-weather.js";
import { ownedRun, readVerified, verifyResult, verifySaved, verifyFailure, VerifiedResults } from "./run-files.js";

const cache = new VerifiedResults();
const queries = {"run-result":readResult, "run-water":waterPoint, "run-mass":massPoint, "run-sankey":sankeyPoint};
function execute(task, signal) {
  const {op, dir, record, entry, base, model, args, runtime} = task;
  if (op === "verify") {
    let parsed;
    try { parsed = task.parsed ?? JSON.parse(task.text); }
    catch { throw new Fault("WORKER_REPORT_INVALID",422,"计算回执无法解析"); }
    const output = verifyResult(dir,record,parsed);
    return {parsed,output};
  }
  if (op === "batch-metrics") return readMetrics(readVerified({dir,r:record},cache),args);
  if (op === "saved") return verifySaved(dir,record);
  if (op === "failed") return verifyFailure(dir,record);
  const loaded = new Map();
  const runs = {
    projects:{read:()=>model, runtime:()=>runtime, signal},
    result(_, id) {
      if (!loaded.has(id)) loaded.set(id, readVerified(ownedRun(base, entry, id), cache));
      return loaded.get(id);
    },
  };
  if (op === "check-link") return checkLink(runs.result(entry,args.run_id),model,args.payload,args);
  if (op === "continuation") {
    const source = runs.result(entry,args.run_id);
    const parent = applyContinuation(args.payload,model,source,args.index,{mode:args.mode});
    parent.summary.is_last = parent.seed.index === source.series.timestamps.length - 1;
    return {payload:args.payload, parent, assessment:args.mode==="seed" ? undefined : weatherAssessment(args.payload,source,parent.seed)};
  }
  if (op === "weather") {
    const seed = prepareWeather(args.payload,runs.result(entry,args.run_id),model.project_id,args.weather);
    return {payload:args.payload,seed};
  }
  if (op === "parent") {
    const source = runs.result(entry,args.run_id);
    if (!isDeepStrictEqual(continuationPoint(source,model.project_id,args.index).seed,args))
      throw new Fault("PARENT_CHANGED",409,"父运行保存点或冻结摘要已改变，请重新预检");
    return true;
  }
  if (!Object.hasOwn(queries,op)) throw new Fault("INVALID_QUERY",422);
  return queries[op](runs,entry,args);
}

let current;
parentPort.on("message", async ({id, task, cancel}) => {
  if (cancel) {
    if (current?.id === cancel) current.controller.abort();
    return;
  }
  const controller = new AbortController();
  current = {id,controller};
  try {
    const value = await execute(task, controller.signal);
    parentPort.postMessage({id,value});
  } catch (err) {
    const error = err instanceof Fault ? err : new Fault("ARTIFACT_INVALID",422,"运行回执或结果文件无法核验");
    parentPort.postMessage({id,error:{code:error.code,status:error.status,message:error.message,context:error.context}});
  } finally {
    current = undefined;
  }
});
