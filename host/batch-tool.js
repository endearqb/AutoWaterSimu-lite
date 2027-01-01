import { defineTool } from "@deepseek-ai/dsh-tools";
import { batchDescription, batchInputSchema, batchOutputSchema, dshSchema } from "../shared/batch-schema.js";
import { Fault } from "../shared/fault.js";
import { registerDomainTools } from "./model-session.js";
import { render } from "./agent-receipt.js";

const plain=s=>String(s??"").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu," ").slice(0,256);
export function approvalSummary(m) {
  const {plan,budget:b,column_summary:summary}=m;
  const fixed=[
    plain(m.project_name)+" · "+plain(m.project_id)+" · 当前 r"+m.current.revision+" / 基准 r"+m.base.revision,
    plain(plan.name||"工况批次")+" · "+b.rows+" 行 / "+b.columns+" 列 / "+b.expanded_targets+" 个目标",
    b.metrics+" 个指标 · 合计时限 "+b.time_limit_sec+" s · 保存 "+b.saved_values+" 个值",
    "备份预计 "+Math.ceil(b.estimated_backup_bytes/1048576)+" MiB / "+b.estimated_backup_files+" 个文件"+(b.backup_warning?"，可能超过备份上限":""),
    "有效至 "+new Date(m.expires_at).toISOString(),
    "plan_sha256 "+m.plan_sha256,
    "可在工作台核对各行输入和对应目标。",
  ];
  const ranges=plan.columns.map(({id,unit},i)=>{
    const {min,max,base_count,default_count}=summary[id];
    const range=min===null?[...new Set(plan.rows.map(r=>r.values[i]).filter(v=>v!=="BASE"))].join("/")||"—":min+" … "+max;
    return plain(id)+" · "+range+" "+plain(unit)+" · BASE "+base_count+" / DEFAULT "+default_count;
  });
  for (let n=ranges.length;n>=0;n--) {
    const text=[...fixed,...ranges.slice(0,n),...(n<ranges.length?["未列出 "+(ranges.length-n)+" 列"]:[])].join("\n");
    if (Buffer.byteLength(text)<=4096) return text;
  }
  throw new Fault("APPROVAL_UNAVAILABLE",403);
}

export function registerBatch(ctx,runs,projects) {
  return registerDomainTools(ctx,defineTool({
    name:"aw_batch",
    description:batchDescription(),
    parameters:dshSchema(batchInputSchema).properties,
    output:{schema:dshSchema(batchOutputSchema),render:render.batch},
    isConcurrencySafe:args=>args?.action==="status" || args?.action==="results",
    async execute(args,exec) {
      try {
        const entry=projects.session(exec.agent.id);
        return await runs.batches.call(entry,args,{
          signal:exec.signal,identity:"dsh",
          toolCall:{callId:exec.callId,rootCallId:exec.rootCallId??exec.callId},
          approve(m,signal) {
            const approval=ctx.get("approval");
            if (!approval) throw new Fault("APPROVAL_UNAVAILABLE",403);
            return approval.request({agent:exec.agent,callId:exec.callId,toolName:"aw_batch",
              reason:approvalSummary(m),signal:exec.signal?AbortSignal.any([signal,exec.signal]):signal});
          },
        });
      } catch (e) {
        if (e instanceof Fault) return {error:e.code,detail:e.message,...(e.context && {context:e.context})};
        return {error:"STORAGE_ERROR",detail:"无法读写或核对批次文件"};
      }
    },
  }));
}
