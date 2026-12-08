import fs from "node:fs";
import { defineTool, projectToolSchema } from "@deepseek-ai/dsh-tools";
import { ToolExecutionPipeline, executeToolBatch } from "@deepseek-ai/dsh-tools/pipeline";
import { Fault } from "../shared/fault.js";

const domain = ["aw_project", "aw_read_model", "aw_read_result", "aw_run", "aw_update_model"];
const skills = ["aw-softening-basis", "aw-udm-daily-rates"];
const skill = defineTool({
  name: "skill",
  description: "读取随插件提供的建模技能。",
  parameters: {name:{type:"string", required:true, enum:skills}},
  output: {schema:{type:"object", additionalProperties:true}, render:(_args, value) => [{type:"text", text:value.content}]},
  execute({name}) {
    if (!skills.includes(name)) throw new Fault("UNKNOWN_SKILL", 422, "请选择随插件提供的建模技能");
    return {name, provider:"autowatersimu", content:fs.readFileSync(new URL("../skills/" + name + "/SKILL.md", import.meta.url), "utf8")};
  },
});

// Only the explicitly selected trial profile owns an executor. A workspace
// binding supplies project context to the domain tools in every DSH preset.
export function installModelOnlyProfile(ctx) {
  if (process.env.AW_MODEL_ONLY !== "1") return;
  const attached = new Map();
  const trusted = new Set(domain.map(name => ctx.tools.get(name)));
  if (trusted.has(undefined)) throw Error("建模工具注册不完整");
  trusted.add(skill);
  const denied = "此专用建模配置只允许项目、模型、计算、结果及随包建模技能。选中的文件请用 aw_read_model(view=attachment)。";

  function attach(agent) {
    if (attached.has(agent)) return;
    const tools = agent.ctx.tools;
    const releases = [];
    const release = () => { for (const dispose of releases.splice(0).reverse()) dispose(); };
    try {
      releases.push(tools.guard(exec => {
        const definition = tools.get(exec.name, exec.agent, exec.toolSet);
        if (exec.agent !== agent || !trusted.has(definition))
          return denied;
      }));
      releases.push(tools.restrict({allow:domain}));
      releases.push(tools.register(skill));
    } catch (err) {
      release();
      throw err;
    }
    const pipeline = new ToolExecutionPipeline(agent.ctx, {
      get(name, scope, toolSet) {
        const definition = tools.executable(name, scope, toolSet);
        return scope === agent && trusted.has(definition) ? definition : undefined;
      },
    });
    try {
      releases.push(tools.setExecutor({
        describe(definitions) {
          return {schemas:definitions.filter(t => trusted.has(t)).map(t => projectToolSchema(t, false))};
        },
        execute: input => executeToolBatch(input, pipeline, 10),
      }));
    } catch {
      release();
      throw new Fault("PROFILE_TOOLSET_MISMATCH", 409, "此会话已有专用工具执行器，请在普通新会话中打开建模工作台");
    }
    attached.set(agent, release);
  }

  ctx.effect(() => {
    const guardRestore = ctx.tools.guard(exec => {
      if (exec.agent && !attached.has(exec.agent)) return denied;
    });
    const onCreate = ctx.on("agent/created", ({agent}) => attach(agent));
    const onGone = ctx.on("agent/disposed", ({agent}) => {
      attached.get(agent)?.();
      attached.delete(agent);
    });
    for (const agent of ctx.agents.list()) attach(agent);
    return () => {
      onGone(); onCreate(); guardRestore();
      for (const dispose of attached.values()) dispose();
      attached.clear();
    };
  });
}

// Attachment IDs in this view refer to files submitted by the session's user.
// Filesystem paths use the host's ordinary tools and their permission policy.
export async function readModelAttachment(ctx, agent, args, signal) {
  const refs = new Map();
  for (const seq of agent.session.surface.nodes) {
    if (!agent.session.isOwnSeq(seq)) continue;
    const event = agent.session.eventAt(seq);
    if (event?.type !== "user/message" || event.data.source.kind !== "user") continue;
    for (const part of event.data.content)
      if (part.type === "file") refs.set(part.attachment.attachmentId, part.attachment);
  }
  if (args.attachment_id === undefined) return {attachments:[...refs.values()].map(r => ({attachment_id:r.attachmentId, name:r.name, bytes:r.bytes}))};
  const ref = refs.get(args.attachment_id);
  if (!ref) throw new Fault("ATTACHMENT_UNAVAILABLE", 404, "请在本会话选入模型文本，再从附件列表取得 attachment_id");
  const store = ctx.get("attachments");
  if (!store || ref.bytes > 4 * 1024 * 1024)
    throw new Fault("ATTACHMENT_UNAVAILABLE", 422, "需要宿主附件服务和 4 MiB 以内的模型文本");
  const chunks = [];
  let size = 0;
  for await (const chunk of store.readFileStream(ref, signal)) {
    size += chunk.length;
    if (size > ref.bytes) throw new Fault("ATTACHMENT_INVALID", 422);
    chunks.push(chunk);
  }
  if (size !== ref.bytes) throw new Fault("ATTACHMENT_INVALID", 422);
  let content;
  try { content = new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks)); }
  catch { throw new Fault("ATTACHMENT_INVALID", 422, "请选入 UTF-8 模型文本"); }
  const offset = args.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length)
    throw new Fault("INVALID_QUERY", 422, "附件读取位置越界");
  if (content.includes("\0")) throw new Fault("ATTACHMENT_INVALID", 422, "请选入 UTF-8 模型文本");
  let end = Math.min(offset + 8192, content.length);
  if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1])) end--;
  return {name:ref.name, attachment_id:ref.attachmentId, offset, content:content.slice(offset, end), ...(end < content.length && {next_offset:end})};
}
