import * as skillFilesystem from "@deepseek-ai/dsh-skill-filesystem";
import { locations } from "./bootstrap.js";
import { Setup } from "./setup.js";
import { Runs } from "./runs.js";
import { registerModelTools } from "./model-tool.js";
import { registerProjectTools } from "./project-tool.js";
import { registerResults } from "./result-tool.js";
import { registerRoutes } from "./routes.js";
import { registerBatch } from "./batch-tool.js";
import { registerRuns } from "./run-tool.js";
import { bundledSkills, installModelOnlyProfile } from "./model-session.js";
import { acquireWriter } from "./lock.js";
import { logUnexpected } from "./log.js";
import { Projects } from "./projects.js";
import { API } from "../shared/version.js";
export const name = "autowatersimu-lite";
export const inject = [
  "connection",
  "webServer",
  "tools",
  "systemPrompt",
  "agents",
  "jobs",
  "subprocess",
];
export function apply(ctx) {
  ctx.plugin(skillFilesystem, bundledSkills);
  const { root, compute } = locations();
  const projects = new Projects(root);
  const runs = new Runs(ctx, projects);
  const setup = new Setup(ctx, projects, runs, compute);
  runs.environmentBusy = () => !!setup.work;
  projects.engines = setup.engines;
  projects.runtime = () => setup.runtime();
  ctx.effect(() => {
    const release = acquireWriter(projects.root);
    try {
      projects.recoverWrites();
      runs.recover();
    } catch (e) {
      release();
      throw e;
    }
    try {
      setup.prune();
    } catch (e) {
      logUnexpected(ctx, "setup prune", e);
    }
    const detach = ctx.jobs.attachController("autowater-workbench");
    return async () => {
      try {
        const closed = await Promise.allSettled([projects.close(), runs.close(), setup.close()]);
        for (const task of closed) if (task.status === "rejected") logUnexpected(ctx, "shutdown", task.reason);
      } finally {
        detach();
        release();
      }
    };
  });
  const result = {
    schema: { type: "object", additionalProperties: true },
    render: (_args, v) => [{ type: "text", text: JSON.stringify(v) }],
  };
  const definitions = [
    ...registerModelTools(ctx, projects, result),
    ...registerProjectTools(ctx, projects, result),
    ...registerRuns(ctx, runs, projects, result, setup),
    ...registerBatch(ctx,runs,projects),
    ...registerResults(ctx, runs, projects),
  ];
  installModelOnlyProfile(ctx, definitions);
  ctx.effect(() => ctx.systemPrompt.section({
    name: "autowatersimu:workbench", order: 1150, interpolate: false,
    text: "在 AutoWaterSimu 工作台建模、画流程或运行仿真时，先用本会话的 aw_read_model(view=overview) 读绑定状态、authoring_mode 和 apply_mode，再用 aw_update_model 修改，项目的新建、切换、重命名、复制和归档用 aw_project。" +
      "完整备份由宿主所有者在「新建」菜单下载。仅在本轮所有者明确给出备份文件绝对路径时用 aw_project(action=restore_file) 预览，等所有者在工作台确认恢复副本。恢复不运行计算。" +
      "authoring_mode=blank 时在当前项目逐批用 mode=preview 搭建（标准 BSM1 也在本图搭建），首批只提议组分和设备节点，再按确认的节点分批配置连线、初值和运行设置，每批最多 32 项。用户要求从示例新建时请按 aw_project(action=list) 列出的模板选择；从空白项目切换示例请用户在「新建 → 示例」选择。" +
      "apply_mode 由工程师在工作台切换。auto 和 full_auto 下当前项目的修改直接保存，回执给出新修订后继续下一批；full_auto 只覆盖本会话的当前项目，其他项目的操作仍需审阅。归档和恢复在所有模式下都要确认。confirm 下返回 pending 后说明预览内容并结束本轮；工程师点「确认并继续」后，会话会收到含项目和修订的回执，读概览后继续未完成的下一批。「仅应用」只保存当前批。aw_project 返回 pending 时说明活动项目、预览对象和确认按钮后结束本轮。" +
      "对象查询、提案审查和合并保存见 aw-model-review。长周期分段、继承初值和时间窗统计见 aw-long-run。同一基准的多行独立试算使用 aw_batch，先核对 aw-run-compare 的批次格式。"+
      "用户要求运行时用 aw_run(action=run) 一次完成预检和启动，只要求预检时用 prepare。计算在后台进行，完成时会话会收到通知，期间不要轮询或 sleep。" +
      "沉淀池选型、节点配置与一维预跑标定三区见 skill aw-clarifier-setup。" +
      "UDM 反应池的写法、多池批量和绑定顺序见 skill aw-udm-authoring；运行对比与结果读取见 aw-run-compare；标准 BSM1 稳态和天气续跑见 aw-bsm1-benchmark；物流、生产等非水处理或固体物料模型见 aw-custom-quantities。按任务需要加载。" +
      "工作台项目只绑定主会话，不要把读写模型、运行或读结果交给子 Agent；子 Agent 只适合读用户提供的研究文件或做网络调研。模型变更、预检、运行和结果以领域工具回执为准，确认后的显示以概览 last_displayed.sidebar 的项目、修订和 generation 为准。",
  }));
  setup.registerUpload(API);
  registerRoutes(ctx, projects, runs, setup);
}
