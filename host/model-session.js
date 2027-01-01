import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import { Fault } from "../shared/fault.js";

export const bundledSkills = {
  providerName: "autowatersimu-lite",
  includeDefaultRoots: false,
  bundledSkillDir: fileURLToPath(new URL("../skills/", import.meta.url)),
  watch: false,
};

const domain = ["aw_batch", "aw_project", "aw_read_model", "aw_read_result", "aw_run", "aw_update_model"];
// The model-only profile can read these packaged guides without general filesystem access.
const skills = [
  "aw-clarifier-setup", "aw-softening-basis", "aw-udm-daily-rates",
  "aw-udm-authoring", "aw-model-review", "aw-long-run", "aw-run-compare",
];
const skill = defineTool({
  name: "skill",
  description: "读取随插件提供的建模技能。",
  parameters: {name:{type:"string", required:true, enum:skills}},
  output: {schema:{type:"object", additionalProperties:true}, render:(_args, value) => [{type:"text", text:value.content}]},
  execute({name}) {
    if (!skills.includes(name)) throw new Fault("UNKNOWN_SKILL", 422, "请选择随插件提供的建模技能");
    return {name, provider:bundledSkills.providerName, content:fs.readFileSync(new URL("../skills/" + name + "/SKILL.md", import.meta.url), "utf8")};
  },
});

// PTC roots only expose run_code. Keep the actual definitions we registered.
export function registerDomainTools(ctx, ...definitions) {
  for (const definition of definitions) ctx.tools.register(definition);
  return definitions;
}

// Restrictions apply to inherited tools. Also filter Agent-local contributions
// and same-name replacements, both when declaring and when resolving calls.
class ModelRegistry extends NativeToolRegistry {
  constructor(agent, trusted) {
    super("autowatersimu-lite");
    this.agent = agent;
    this.trusted = trusted;
  }
  get(name, scope) {
    if (scope !== this.agent) return;
    const definition = super.get(name, scope);
    return this.trusted.has(definition) ? definition : undefined;
  }
  getAll(scope) {
    return scope === this.agent ? super.getAll(scope).filter(t => this.trusted.has(t)) : [];
  }
}

// Only the explicitly selected trial profile owns a per-Agent root.
export function installModelOnlyProfile(ctx, definitions) {
  if (process.env.AW_MODEL_ONLY !== "1") return;
  const attached = new Map();
  if (definitions.length !== domain.length || !domain.every(name => definitions.some(t => t.name === name)))
    throw Error("建模工具注册不完整");
  const trusted = new Set([...definitions, skill]);
  const denied = "此专用建模配置只允许项目、模型、计算、结果及随包建模技能。选中的文件请用 aw_read_model(view=attachment)。";

  function attach(agent) {
    if (attached.has(agent)) return;
    const tools = agent.ctx.get("tools");
    const releases = new DisposableStack();
    try {
      releases.defer(tools.guard(exec => {
        if (exec.agent !== agent || !trusted.has(exec.definition)) return denied;
      }));
      releases.defer(tools.restrict({allow:domain}));
      releases.defer(tools.register(skill));
      try {
        releases.defer(tools.setRoot(new ModelRegistry(agent, trusted)));
      } catch (cause) {
        const error = new Fault("PROFILE_TOOLSET_MISMATCH", 409, "无法启用建模工具，请检查此会话的工具注册表和预设");
        error.cause = cause;
        throw error;
      }
      attached.set(agent, releases);
    } catch (err) {
      releases.dispose();
      throw err;
    }
  }

  ctx.effect(() => {
    const lifetime = new DisposableStack();
    try {
      lifetime.defer(ctx.tools.guard(exec => {
        if (exec.agent && !attached.has(exec.agent)) return denied;
      }));
      lifetime.defer(() => {
        const pending = new DisposableStack();
        for (const releases of attached.values()) pending.use(releases);
        attached.clear();
        pending.dispose();
      });
      lifetime.defer(ctx.on("agent/created", ({agent}) => attach(agent)));
      lifetime.defer(ctx.on("agent/disposed", ({agent}) => {
        const releases = attached.get(agent);
        attached.delete(agent);
        releases?.dispose();
      }));
      for (const agent of ctx.agents.list()) attach(agent);
      return () => lifetime.dispose();
    } catch (err) {
      lifetime.dispose();
      throw err;
    }
  });
}

// Attachment IDs in this view refer to files submitted by the session's user.
// Filesystem paths use the host's ordinary tools and their permission policy.
export async function readModelAttachment(ctx, agent, args, signal) {
  const refs = new Map();
  const {session} = agent;
  const nodes = session.surface.nodes;
  const events = await session.readEvents();
  for (const seq of nodes) {
    if (!session.isOwnSeq(seq)) continue;
    const event = events[seq];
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
