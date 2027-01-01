import { requireOwnerTurn } from "./admission.js";
import { registerDomainTools } from "./model-session.js";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { Fault } from "./projects.js";
import { compactReview, reviewDetails, reviewReceipt } from "./run-review.js";
import { render } from "./agent-receipt.js";

function requestRunApproval(ctx, exec, review) {
  const approval = ctx.get("approval");
  if (!approval) throw new Fault("APPROVAL_UNAVAILABLE", 403);
  const reason = [
    review.model_name + " · " + review.model_id + " · r" + review.source_revision,
    review.nodes + " 个节点 / " + review.edges + " 条边 · " + review.components.join("、"),
    review.engine + " · " + review.worker_version,
    JSON.stringify(review.parameters) + " · 超时 " + review.time_limit_sec + " s",
    review.scenario?.name,
    "有效至 " + new Date(review.expires_at).toISOString(),
    JSON.stringify(compactReview(review).input_summary),
    review.defaults.join("、"),
    "输入 SHA-256 " + review.job_sha256,
  ].filter(Boolean).join("\n");
  return approval.request({ agent: exec.agent, callId: exec.callId, toolName: "aw_run", reason, signal: exec.signal });
}

export function registerRuns(ctx, runs, projects, output, setup) {
  return registerDomainTools(ctx,
    defineTool({
      name: "aw_run",
      description:
        "运行当前项目的计算。model_id 填 aw_read_model(view=overview) 的 project_id（不是 UDM 定义 ID），expected_revision 填当前修订。" +
        "用户要求运行时用 action=run：在一次调用内预检并启动，预检有问题时返回原因而不启动；full_auto 直接启动，其他模式由 DSH 请求一次性批准。只要求预检时用 prepare，之后 start 传本次 run_id 和 job_sha256。" +
        "计算在后台进行，完成后会话会收到完成通知：启动后不要轮询 status，也不要 sleep 等待，可以结束本轮或做别的事；收到通知后直接用 aw_read_result 读结果，失败时用 status(run_id) 看原因。" +
        "预检报缺初值时按 context.missing 用 fill_missing_initials 一次补齐。确认单约 10 分钟后过期，过期、被替换或输入变化时用 reprepare 传原 run_id 和 job_sha256，或重新 run。" +
        "environment 查询计算环境，宿主所有者可用 setup 申请一次性批准准备计算环境。Lite 使用 NumPy/SciPy CPU 引擎。" +
        "check_continuation 带 expected_generation 只读核对进水切片和父段衔接。parent_mode=seed 只继承匹配的节点状态，工艺可不同。续算用 parent_run_id 和可选 parent_index（默认末点），先把子工况的进水和运行设置改好。BSM1 稳态、旱天、雨天和暴雨续跑的参数见 skill aw-bsm1-benchmark。" +
        "工况对比：save_scenario 用 run_id、job_sha256 和 name 保存冻结输入，list_scenarios 列出工况，prepare 或 run 可传 scenario_id 重跑、base_scenario_id 看差异，compare_scenarios 列出方程、参数、来源和其他输入的差别。" +
        "details 带 run_id 和 job_sha256，按 node_id 或 offset 读单池，section=network 读水力与进水。status 不带 run_id 时列出当前项目的运行历史；cancel 用 run_id。",
      parameters: {
        action: {
          type: "string",
          required: true,
          enum: [
            "run",
            "prepare", "check_continuation",
            "start", "details", "reprepare", "save_scenario", "list_scenarios", "compare_scenarios",
            "status",
            "cancel",
            "environment",
            "setup",
          ],
        },
        model_id: { type: "string" },
        expected_revision: { type: "integer" },
        expected_generation: { type: "integer" },
        engine: { type: "string", enum: ["numpy"] },
        time_limit_sec: { type: "integer" },
        parent_run_id: { type: "string" },
        parent_index: { type: "integer" },
        parent_mode: { type: "string", enum: ["continue", "seed"], description: "默认 continue 要求父子工艺相同；seed 只继承节点状态，工艺可不同。" },
        steady_run_id: { type: "string" },
        dry_run_id: { type: "string" },
        weather: { type: "string", enum: ["dry", "rain", "storm"] },
        run_id: { type: "string" },
        job_sha256: { type: "string" },
        scenario_id:{type:"string",description:"prepare 可重跑此命名工况的冻结输入；compare_scenarios 的目标工况。"},
        base_scenario_id:{type:"string"}, name:{type:"string",description:"save_scenario 用当前确认单或历史运行的 run_id、job_sha256 保存独立命名工况。"},
        section:{type:"string",enum:["reactors","network"]}, node_id:{type:"string"}, offset:{type:"integer"},
      },
      output: { ...output, render: render.run },
      async execute(args, exec) {
        // Starting needs the reviewed intent; a denied approval drops it so a stale card cannot start later.
        const start = async (entry, id, hash) => {
          const previous = runs.existing(entry, id, hash);
          if (previous) return runs.status(entry, id);
          const { p } = runs.intent(entry, id, hash);
          if (projects.applyMode(entry) !== "full_auto" && (await requestRunApproval(ctx, exec, p.review)) !== "allowed-once") {
            if (runs.intents.get(entry.sessionId) === p)
              runs.intents.delete(entry.sessionId);
            throw new Fault("APPROVAL_DENIED", 403);
          }
          exec.signal?.throwIfAborted();
          return runs.start(entry, id, hash, {
            callId: exec.callId,
            rootCallId: exec.rootCallId ?? exec.callId,
          },exec.signal);
        };
        try {
          const entry = projects.session(exec.agent.id),
            id = args.run_id;
          if (args.action === "environment") return setup.status();
          if (args.action === "setup") {
            const state = setup.status();
            if (state.busy || state.phase === "ready") return state;
            const ownerTurn = await requireOwnerTurn(ctx, exec);
            const approval = ctx.get("approval");
            if (
              !approval ||
              (await approval.request({
                agent: exec.agent,
                callId: exec.callId,
                toolName: "aw_run",
                reason: setup.reason(),
                signal: exec.signal,
              })) !== "allowed-once"
            )
              throw new Fault("APPROVAL_DENIED", 403);
            if (ownerTurn !== await requireOwnerTurn(ctx, exec)) throw new Fault("OWNER_REQUIRED",403);
            return setup.start();
          }
          if (args.action === "check_continuation") return await runs.checkContinuation(entry,args,exec.signal);
          if (args.action === "details") return reviewDetails(runs,entry,args);
          if (args.action === "save_scenario") return runs.saveScenario(entry,args);
          if (args.action === "list_scenarios") return {scenarios:runs.scenarios.list(entry)};
          if (args.action === "compare_scenarios") return runs.scenarios.compare(entry,args.base_scenario_id,args.scenario_id);
          if (args.action === "prepare" || args.action === "reprepare" || args.action === "run") {
            const review = args.action === "reprepare" ? await runs.reprepare(entry,id,args.job_sha256,exec.signal) : await runs.prepare(entry,args,exec.signal);
            // The engineer may have changed modes during the engine check.
            const receipt = { ...reviewReceipt(runs,entry,review,args.base_scenario_id), apply_mode:projects.applyMode(projects.session(exec.agent.id)) };
            if (args.action !== "run") return receipt;
            try {
              return { ...receipt, started: await start(entry, review.run_id, review.job_sha256) };
            } catch (e) {
              if (!(e instanceof Fault)) throw e;
              return { ...receipt, start_error: { error: e.code, detail: e.message } };
            }
          }
          if (args.action === "status")
            return id
              ? await runs.status(entry, id,exec.signal)
              : { runs: runs.history(entry) };
          if (args.action === "cancel") return runs.stop(entry, id);
          if (args.action !== "start") throw new Fault("INVALID_ACTION");
          return await start(entry, id, args.job_sha256);
        } catch (e) {
          if (e instanceof Fault) return { error: e.code, detail: e.message, ...(e.context && {context:e.context}) };
          throw e;
        }
      },
    }),
  );
}
