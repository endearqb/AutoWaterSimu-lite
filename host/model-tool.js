import { readModelAttachment, registerDomainTools } from "./model-session.js";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { Fault } from "./projects.js";
import { candidateSchema } from "./udm-tool.js";
import { reactionCandidate } from "../shared/reaction-entry.js";
import { appliedCandidate, appliedDigest, udmSeed } from "./udm.js";
import { topologySchema } from "./topology.js";
import { applyWithApproval } from "./proposal-approval.js";
import { settle } from "./apply-mode.js";
import { templates } from "./templates.js";
import { checkTransferChain } from "../shared/transfer-chain.js";
import { inspectHydraulics } from "../shared/hydraulics.js";
import { catalogEntry, catalogIndex } from "./input-catalog.js";
import { graphCapacity } from "./capacity.js";
import { previewParameters } from "./project-parameters.js";
import { dshSchema, parameterOverridesSchema } from "../shared/batch-schema.js";
import { proposalReceipt, render } from "./agent-receipt.js";

const field = (type) => ({ type, required: true });
const fieldOpt = (type) => ({ type });

// One line per reactor so the agent can batch drafts and bindings without reading each pool.
function draftStatus(read, model, id) {
  const d = read(id), b = model.udm_workspace?.bindings?.[id];
  const state = !d || d.discarded ? "none" : d.needs_recheck ? "stale" : !d.review ? "draft" :
    d.review.issues.length ? "issues" : d.review.digest === appliedDigest(model, id) ? "applied" : "validated";
  return { draft_revision: d?.revision ?? 0, state, ...(b && { bound: b.model_id.slice(0, 8) + " v" + b.version }) };
}

// Save one pool's draft and check it at once; an absent compute environment leaves issues null.
async function saveChecked(projects, entry, request, signal) {
  signal.throwIfAborted();
  const saved = projects.udm.save(entry, request, "agent");
  try {
    const d = await projects.udm.preview(entry, { ...request, expected_draft_revision: saved.revision }, signal);
    return { d, issues: d.review?.issues ?? null };
  } catch (e) {
    signal.throwIfAborted();
    if (!(e instanceof Fault)) throw e;
    return { d: saved, issues: null, validation: e.code === "ENV_NOT_READY" ? e.message : e.code + " · " + e.message };
  }
}

// Model read and preview → human approval → revision save tools for the bound project.
export function registerModelTools(ctx, projects, output) {
  return registerDomainTools(ctx,
    defineTool({
      name: "aw_read_model",
      description:
        "只读查询本会话绑定的工作台项目。先用 view=overview 读取绑定状态、project_id、revision、generation、authoring_mode、apply_mode、项目列表和模板。" +
        "不带 view 读取节点、边、参数及单位、画布分区 zones、合成量 composites 与 composite_presets、界面用词 vocabulary，UDM 项目另给 reactor_drafts（各池草稿修订、校验状态和已绑定版本），可据此批量写草稿和绑定。" +
        "view=review 带 proposal_id 查提案状态。view=object 带 object_id 读取单个对象，进水节点可带 time_h 按原表绝对小时查 forcing.lookup 的行号或相邻样本；指定反应池时同时给出该池草稿 candidate、expected_draft_revision、dependency_changes 和 issues。工程师用分区名指代池子时按 zones 的 node_ids 定位。" +
        "view=capacity 附 plan（预计节点、边、组分、时长、每小时步数、传质边）在首份建图前核对保存点预算。view=catalog 列标准输入目录，附 entry_id 读条目来源、精确数值和单位。" +
        "view=hydraulics 对当前项目做只读水量预检，可指定 hours、time_h，用 node_ids 只看相关边；边较多且预检通过时只列非固定或随时间变化的边。view=transfer_chain 携带 group_id 和按预期顺序的 node_ids，核对缺失、重复或多余的传质边。" +
        "view=attachment 列出用户选入的模型文本，再传 attachment_id，长文本用 next_offset 续读。" +
        "问总氮、总 COD 等合计量的去向时，先看已有合成量，没有就按预设或自定项用 set_composite 提案。工作台工具只在绑定项目的主会话可用，子 Agent 调用会被拒绝。",
      parameters: {
        view: { type: "string", enum: ["overview", "object", "review", "capacity", "catalog", "transfer_chain", "hydraulics", "attachment"] },
        plan:{type:"object",additionalProperties:false,description:"首份建图方案用 view=capacity 按预计总数预报。新传质边须计入 transfer_edges、每点通量数 transfer_values_per_point。",properties:{
          nodes:{type:"integer"},edges:{type:"integer"},components:{type:"integer"},hours:{type:"number"},steps_per_hour:{type:"integer"},
          transfer_edges:{type:"integer"},transfer_values_per_point:{type:"integer"}}},
        attachment_id: fieldOpt("string"), offset: fieldOpt("integer"),
        entry_id: fieldOpt("string"),
        hours:fieldOpt("number"), time_h:fieldOpt("number"),
        group_id: fieldOpt("string"),
        node_ids: { type:"array", items:{type:"string"} },
        project_id: fieldOpt("string"),
        object_id: fieldOpt("string"),
        proposal_id: fieldOpt("string"),
      },
      output: { ...output, render: render.model },
      execute(args, exec) {
        let entry;
        try {
          entry = projects.session(exec.agent?.id);
        } catch (error) {
          if (error.code === "PROJECT_ACCESS_DENIED" && exec.agent?.id && !args.project_id && !args.object_id)
            return { bound: false, templates, next: "请在本会话的工作台选择「空白 UDM 项目」或「用混合槽示例开始」",
              note: "工作台项目只绑定到用户直接对话的主会话。子 Agent 无法读写或运行该项目，请停止重试，把需要的模型修改交回主会话执行。" };
          throw error;
        }
        if (args.view === "attachment") return readModelAttachment(ctx, exec.agent, args, exec.signal);
        const model = projects.read(entry);
        if (
          args.project_id !== undefined &&
          args.project_id !== model.project_id
        )
          throw new Fault("PROJECT_ACCESS_DENIED", 403);
        if (args.view === "review") {
          if (!args.proposal_id || args.object_id || args.time_h!==undefined) throw new Fault("INVALID_INPUT",422,"请指定 proposal_id");
          return {bound:true,read_only:true,...proposalReceipt(projects.proposal(entry,args.proposal_id))};
        }
        if (args.proposal_id || (args.view === "object" && !args.object_id))
          throw new Fault("INVALID_INPUT",422,"请核对 view 和对象编号");
        const overview = projects.overview(entry, model);
        if (args.view === "hydraulics") {
          const report = inspectHydraulics(model,{hours:args.hours,time_h:args.time_h});
          if (!args.node_ids?.length || !Array.isArray(report.flows)) return report;
          const ids = new Set(args.node_ids);
          return {...report, flows:report.flows.filter(f => ids.has(f.source) || ids.has(f.target))};
        }
        if (args.view === "overview") return overview;
        if (args.view === "capacity") return {project_id:model.project_id,revision:model.revision,current:overview.capacity,
          ...(args.plan && {planned:graphCapacity(model,args.plan)})};
        if (args.view === "transfer_chain") return {project_id:model.project_id, revision:model.revision, ...checkTransferChain(model.editor, args.group_id, args.node_ids)};
        if (args.view === "catalog") return { project_id: model.project_id, revision: model.revision,
          ...(args.entry_id ? { entry: catalogEntry(args.entry_id) } : { entries: catalogIndex }) };
        const summary = { ...overview, ...projects.summary(model, args.object_id, args.view==="object"?args.time_h:undefined) };
        const reactors = model.editor.nodes.filter((n) => n.type === "udm");
        const target = reactors.find((n) => n.id === args.object_id) ??
          (!args.object_id && reactors.length === 1 ? reactors[0] : null);
        if (model.model_family === "udm") {
          summary.reactor_ids = reactors.map((n) => n.id);
          if (!args.object_id) {
            const drafts = projects.udm.reader(entry, model, overview.generation);
            summary.reactor_drafts = Object.fromEntries(reactors.map(n => [n.id, draftStatus(drafts, model, n.id)]));
          }
        }
        if (target && model.model_family === "udm") {
          const draft = projects.udm.state(entry, model, target.id);
          summary.udm = {
            node_id: target.id,
            expected_draft_revision: draft?.revision ?? 0,
            draft_base_revision: draft?.base_revision ?? null,
            candidate:
              draft?.candidate ?? appliedCandidate(model, target.id) ?? udmSeed(model, target.id),
            applied: appliedCandidate(model, target.id),
            binding: model.udm_workspace?.bindings?.[target.id] ?? null,
            needs_recheck: draft?.needs_recheck ?? false,
            dependency_changes: draft?.dependency_changes ?? [],
            issues: draft?.review?.issues ?? null,
          };
        }
        summary.model_family = model.model_family;
        return summary;
      },
    }),
    defineTool({
      name: "aw_update_model",
      description:
        "修改本会话的当前项目。每次调用带 aw_read_model 返回的 project_id 和 expected_revision；bind_model_version、batch_override 另带 expected_generation。新建、切换、重命名、复制或归档项目用 aw_project。" +
        "apply_mode=auto 或 full_auto 时直接保存并返回 status=applied 和 applied_revision，用它作为下一批的 expected_revision 继续，不必重读概览；confirm 时返回 pending，按 topology_review 向用户说明后结束本轮，工程师确认后会话会收到含新修订的回执。mode=apply 仅在用户明确要求在聊天中执行时申请 DSH 一次性批准，禁止自行授权。" +
        "合并提交初值与逐池参数时用 preview，带 expected_generation、带 units 的 set_initials 或初值 changes，以及 parameter_overrides（逐项给 node_id、parameter、unit、old_value、value，null 表示无覆盖）。合计最多 32 项。水温和水龄用 set_components 声明 quantity_class=intensive 和 quantity=temperature 或 water_age，省略物料基准。"+
        "mode=preview：topology 为按序执行的操作，每批 1–32 项，一个工艺修改放在同一批；changes 可同批修改数值（在拓扑之后执行）。add_node 的进出水和排口节点也要正容积（可填 1 m³）。传统浓度单位的组分须给出基准（basis 或单位中的 as X），没有化学基准时写计量对象名。" +
        "排口和其他节点的初值都须填写，可用 fill_missing_initials(id=project,node_ids,values) 一次补齐。标准数据先读 view=catalog 再 apply_catalog。set_run_settings(id=project) 设 hours、steps_per_hour、solver_method（bdf_sparse 或 lsoda）、tolerance、max_step_h。set_flow_rule 设 fixed、inlet 或 balance。拓扑或流量修改后用 view=hydraulics 核对。" +
        "负荷指令未指明修改流量还是浓度、单位或同名对象不清楚时先追问。说明提案有效期时用回执 ttl_seconds。" +
        "UDM 反应池（写法、量纲和多池流程见 skill aw-udm-authoring）：mode=udm_draft 写入完整 candidate，或用 entry_id 加 profile 取目录定义；带 node_id 和 expected_draft_revision（reactor_drafts 中的 draft_revision）。保存后立即校验，issues=[] 表示通过，null 表示计算环境未就绪。" +
        "同一定义写入多个池时改传 targets=[{node_id,expected_draft_revision}]（最多 32 个），一次保存并逐池校验，不要逐池重复提交。池间只有参数取值不同时共用一个定义，绑定后用 batch_override 设差异。" +
        "bind_model_version 用 targets 绑定定义完全相同、校验通过的草稿，不同定义分组各绑一次。校验结论只随本池依赖（草稿、组分单位与基准、本池容积和初值）失效，绑定其他池或改布局不影响。" +
        "batch_override 传已绑定的参考池 node_id 和 overrides（参数名到数值，null 恢复定义值），可传 zone_id 限定分区。udm_validate 只用于复核已有草稿。草稿 state=stale 时先读 dependency_changes，核对后以 rebase=true 显式重存。参数须写来源，未知值填 null。",
      parameters: {
        mode: { type: "string", required: true, enum: ["preview", "apply", "udm_draft", "udm_validate", "bind_model_version", "batch_override"] },
        project_id: fieldOpt("string"),
        expected_generation: fieldOpt("integer"),
        expected_revision: fieldOpt("integer"),
        proposal_id: fieldOpt("string"),
        node_id: {type:"string", description:"目标反应池的实际节点 ID。先用 aw_read_model(object_id) 读取项目组分、基准和该池草稿。"},
        expected_draft_revision: {type:"integer", description:"使用该池返回的 expected_draft_revision。udm_draft 保存后用回执 draft_revision 调用 udm_validate。"},
        candidate: candidateSchema,
        entry_id: fieldOpt("string"),
        profile: fieldOpt("string"),
        rebase: {type:"boolean", description:"草稿依赖已变化（state=stale）时，核对 dependency_changes 后才显式传 true；批量写入时对全部 targets 生效。"},
        zone_id: fieldOpt("string"),
        parameter_overrides: dshSchema(parameterOverridesSchema),
        overrides: {type:"object",additionalProperties:true,description:"同版本各池共用的参数覆盖，null 恢复定义值"},
        targets: {type:"array",description:"bind_model_version：同一定义、校验通过的各池草稿；udm_draft：把同一 candidate 写入这些池。逐池给节点 ID 和当前草稿修订",
          items:{type:"object",additionalProperties:false,properties:{node_id:field("string"),expected_draft_revision:field("integer")}}},
        topology: topologySchema,
        changes: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              object_type: field("string"),
              object_id: field("string"),
              field: {
                type: "string",
                required: true,
                description: "concentration, volume, flow_rate, a 或 b",
              },
              component: fieldOpt("string"),
              old_value: {
                required: true,
                oneOf: [
                  { type: "number" },
                  { type: "null" },
                  { type: "string" },
                ],
              },
              value: field("number"),
              unit: field("string"),
            },
          },
        },
      },
      output: { ...output, render: render.update },
      async execute(args, exec) {
        const entry = projects.session(exec.agent?.id);
        const signal = AbortSignal.any([projects.scope(entry).signal, exec.signal].filter(Boolean));
        signal.throwIfAborted();
        if (args.parameter_overrides!==undefined) {
          if (args.mode!=="preview") throw new Fault("INVALID_MODE",422,"合并修改只适用于 preview");
          const scope=projects.scope(entry);
          const p=await previewParameters(projects,entry,args,"chat",signal,()=>projects.assertScope(entry,scope));
          return settle(projects,entry,p);
        }
        if (args.mode === "batch_override")
          return settle(projects, entry, await projects.udm.previewOverrides(entry,{...args,model_id:args.project_id},"chat",signal));
        if (args.mode === "bind_model_version")
          return settle(projects, entry, projects.udm.previewBindings(entry,{...args,model_id:args.project_id},"chat"));
        if (args.mode === "udm_draft" || args.mode === "udm_validate") {
          const request = { ...args, model_id: args.project_id };
          if (args.mode === "udm_draft" && (args.entry_id !== undefined || args.profile !== undefined)) {
            if (args.candidate !== undefined) throw new Fault("INVALID_UDM", 422, "请选择目录定义或完整自编候选");
            request.candidate = reactionCandidate(catalogEntry(args.entry_id), args.profile);
          }
          if (args.mode === "udm_draft" && args.targets !== undefined) {
            if (args.node_id !== undefined || args.expected_draft_revision !== undefined)
              throw new Fault("INVALID_INPUT", 422, "批量写入时只用 targets 指定各池和草稿修订");
            const targets = args.targets;
            if (!Array.isArray(targets) || !targets.length || targets.length > 32 || new Set(targets.map(t => t?.node_id)).size !== targets.length)
              throw new Fault("INVALID_INPUT", 422, "请选择 1–32 个不同的反应池");
            const drafts = [];
            for (const t of targets) {
              try {
                const r = await saveChecked(projects, entry, { ...request, node_id: t.node_id, expected_draft_revision: t.expected_draft_revision }, signal);
                drafts.push({ node_id: t.node_id, draft_revision: r.d.revision, issues: r.issues, ...(r.validation && { validation: r.validation }) });
              } catch (e) {
                signal.throwIfAborted();
                if (!(e instanceof Fault)) throw e;
                let detail = e.message;
                if (e.code === "DRAFT_CONFLICT") {
                  const model = projects.read(entry), d = projects.udm.state(entry, model, t.node_id);
                  detail = d?.needs_recheck && args.rebase !== true ? "本池依赖已变化，核对 dependency_changes 后传 rebase=true" :
                    "当前草稿修订为 " + (d?.revision ?? 0);
                }
                drafts.push({ node_id: t.node_id, error: e.code, detail });
              }
            }
            const passed = drafts.filter(d => Array.isArray(d.issues) && !d.issues.length).length;
            return { project_id: args.project_id, status: "draft", saved: drafts.filter(d => !d.error).length, passed, drafts };
          }
          if (args.mode === "udm_draft") {
            const r = await saveChecked(projects, entry, request, signal);
            return { project_id: r.d.project_id, node_id: r.d.node_id, draft_revision: r.d.revision, candidate: r.d.candidate,
              issues: r.issues, ...(r.validation && { validation: r.validation }), author: r.d.author, status: "draft" };
          }
          const d = await projects.udm.preview(entry, request, signal);
          return {
            project_id: d.project_id,
            node_id: d.node_id,
            draft_revision: d.revision,
            candidate: d.candidate,
            issues: d.review?.issues ?? null,
            author: d.author,
            status: "draft",
          };
        }
        if (args.mode === "preview") return settle(projects, entry, projects.preview(entry, args, "chat"));
        if (args.mode !== "apply") throw new Fault("INVALID_MODE");
        return applyWithApproval(ctx, projects, entry, args.proposal_id, exec, "aw_update_model");
      },
    }),
  );
}
