import { registerDomainTools } from "./model-session.js";
import { render } from "./agent-receipt.js";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { Fault, projectActions } from "./projects.js";
import { applyWithApproval } from "./proposal-approval.js";
import { settle } from "./apply-mode.js";
import { requireOwnerTurn } from "./admission.js";
import { templates } from "./templates.js";

const done = {
  create: "新建并切换到",
  select: "切换到",
  rename: "重命名为",
  duplicate: "复制并切换到",
  archive: "归档",
  restore: "恢复",
};

const listFieldsHint = "先调用 aw_project(action=list)，将返回的 project_id、revision 和 generation 分别填入 project_id、expected_revision 和 expected_generation。";
const createNameHint = "create 使用模板名称，请省略 name。新项目生效后可用 rename 改名。";

// Project catalog operations share the model tools' preview → sidebar confirmation flow.
export function registerProjectTools(ctx, projects, output) {
  return registerDomainTools(ctx,
    defineTool({
      name: "aw_project",
      description:
        "管理当前工作台的项目（流程图）列表。action=list 读取活动项目、revision、generation、项目列表、已归档项目和可用模板。bound=false 时按 next 提示用户在工作台选择首个项目。" +
        "新建、切换、重命名、复制、归档或恢复项目前，" + listFieldsHint +
        "create 用 template_id 新建并切换。select 用 target_id 切换。rename 用 name 和可选 target_id（默认当前项目）改名。" +
        "duplicate 复制 target_id（默认当前项目）为新项目并切换，可选 name。archive 把非当前项目移出列表，文件保留。restore 把已归档项目放回列表。" +
        "restore_file 仅用于宿主所有者在本轮消息中明确指定的本机 ZIP 或 JSON 完整备份绝对路径 file_path。仅预览，始终由所有者在工作台确认恢复新副本，禁止用 apply 代替。" +
        "apply_mode=confirm 时只生成预览，返回 pending 后说明 message 并结束本轮，由用户在右栏确认。apply_mode=auto 时归档和恢复仍需确认，其他操作直接生效。full_auto 授权当前项目改名，其他项目操作仍要审阅。返回 applied 后继续。" +
        "apply 带 proposal_id，仅在用户明确要求在聊天中执行时申请 DSH 一次性批准。确认后用 list 核对结果。",
      parameters: {
        action: { type: "string", required: true, enum: ["list", ...projectActions, "restore_file", "apply"] },
        project_id: { type: "string" },
        expected_revision: { type: "integer" },
        expected_generation: { type: "integer" },
        template_id: { type: "string", enum: templates.map((t) => t.id) },
        target_id: { type: "string" },
        name: { type: "string", description: "1–60 个字符，rename 必填，duplicate 可选。" + createNameHint },
        proposal_id: { type: "string" },
        file_path: { type: "string", description: "restore_file 专用。使用用户本轮指定的本机绝对路径。" },
      },
      output: { ...output, render: render.project },
      async execute(args, exec) {
        if (args.action === "list") {
          let entry;
          try {
            entry = projects.session(exec.agent?.id);
          } catch (error) {
            if (error.code === "PROJECT_ACCESS_DENIED" && exec.agent?.id)
              return { bound: false, templates, next: "请在本会话的工作台选择「空白 UDM 项目」或「用混合槽示例开始」" };
            throw error;
          }
          const catalog = projects.catalog(entry), model = projects.read(entry, catalog.active);
          return { bound: true, project_id: model.project_id, name: model.editor.name, revision: model.revision,
            authoring_mode: model.editor.metadata?.authoring_mode ?? "default", generation: catalog.generation,
            apply_mode: projects.applyMode(entry),
            projects: catalog.items, archived: catalog.archived ?? [], templates };
        }
        const entry = projects.session(exec.agent?.id);
        if (args.action === "apply") return applyWithApproval(ctx, projects, entry, args.proposal_id, exec, "aw_project");
        const missing = ["project_id", "expected_revision", "expected_generation"].filter(field => args[field] === undefined);
        if (missing.length) {
          const nameHint = args.action === "create" && args.name !== undefined ? createNameHint : "";
          throw new Fault("INVALID_INPUT", 422, `缺少 ${missing.join("、")}。${listFieldsHint}${nameHint}`);
        }
        if (args.action === "restore_file") {
          if (!args.file_path || typeof args.file_path !== "string" || args.file_path.length > 4096)
            throw new Fault("INVALID_INPUT",422,"请明确指定 file_path");
          const turn = await requireOwnerTurn(ctx,exec,args.file_path);
          const p = await projects.backups.preview(entry,{...args,model_id:args.project_id},
            {file:args.file_path,signal:exec.signal,checkTurn:async()=>{
              if (await requireOwnerTurn(ctx,exec,args.file_path) !== turn) throw new Fault("AUTHORIZATION_CHANGED",409);
            }});
          const b = p.preview.backup;
          return {...p,next_action:"wait_for_user",confirmation_button:"确认恢复副本",
            message:"已核验 "+b.filename+"，含 "+b.scenarios+" 个工况、"+b.drafts+" 份草稿、"+b.results+
              " 份结果。请宿主所有者在工作台确认恢复副本，不会启动计算。"};
        }
        const p = projects.previewProject(entry, args, "chat");
        const switches = ["create", "select", "duplicate"].includes(p.project_action);
        const bsm1 = switches && p.preview.bsm1_open_steady ? "五池模板支持标准开环稳态计算，切换后可预检并确认运行。" : "";
        const change = done[p.project_action] + " " + p.preview.name;
        return settle(projects, entry, p, {
          pendingMessage: `已生成「${change}」的预览卡。当前活动项目仍为「${p.project_name}」（修订 ${p.base_revision}）。` +
            "在右栏确认后生效。「确认并继续」会通知本会话，「仅应用」只保存选择。" + bsm1,
          appliedMessage: `直接${change}，不用等待确认。用 list 核对后继续。` + bsm1,
        });
      },
    }),
  );
}
