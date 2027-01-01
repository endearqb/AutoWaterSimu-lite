---
name: aw-run-compare
description: 在 AutoWaterSimu Lite 用 aw_batch 批量试算、补算和汇总独立工况，运行仿真、做多工况参数对比或读取比较结果时使用，给出最少调用的运行循环、工况保存和结果查询方法。
---

# 运行和工况对比

## 同一基准的独立工况

两个以上独立工况且变化项均在下列类型内，用 `aw_batch` 一次提交整表，无需逐行保存修改。单个工况或逐个确认用 `aw_run`。公式、拓扑或组分定义改变时先按原流程审阅并保存新基准。下一段依赖上一段的末态时用 `aw-long-run`。

1. 从概览取 `project_id`、`expected_revision=revision` 和 `expected_generation=generation`。仅预检用 `action=prepare`，要求运行用 `run`。两者随表传这三个字段、全新 UUID `request_id` 和 `plan`。原样重传沿用原请求号。已有预检单只传 action、project_id、新 request_id、sim_batch_id、plan_sha256。
2. `plan.columns` 按顺序列出 id、kind、object_id 或显式 object_ids、unit。initial 加 component，volume 和 flow_rate 指明节点或固定边，edge_transform 加 component 与 field（a 或 b），udm_parameter 和 transfer_parameter 加 parameter，setting 用 object_id=project 和 field。每行 `rows` 给唯一 case_id 和等长 values。BASE 保留各自基准，DEFAULT 仅用于恢复绑定池参数默认值。单批最多 64 行、32 列、512 个展开目标，整请求 256 KiB。脚本制表同时计算 `plan.input_checks`，每列 ID 对应 {sum,weighted_sum}，后者按从 1 起的行号乘数值再相加。保留值和枚举不计入合计。按 column_summary 复核。
3. 需要的读数放进 `plan.metrics`，最多 32 项。每项给 id、op、metric、object_id、component。末值用 final，保存点用 point 加 index 或 time_h，库存差用 delta、inventory 加 from_h 和 to_h。均值 mean、累计负荷 total_load、超限 exceedance 加 threshold、分位 quantile 加 p 均给时间窗。只报已核验的读数与单位，业务比值另算。
4. 超过 8 秒先返回 `checking` 时，告知编号和建议时间，按 `suggested_check_after_s` 用编号查 `status`。手动模式离开原调用后不会自动弹出批准或通知。若为 `prepared`，仅预检到此结束。用户要求运行时用新 request_id、原 sim_batch_id 和 plan_sha256 发起一次 run。仅在 `accepted=true` 后等 DSH 的一次后台完成通知，接收不代表成功。不要轮询或用脚本等待。预检失败用 status、detail=errors。撤销预检、待审、执行分别用 cancel、全新 request_id 和 target=check、review（带 plan_sha256）、execution。
5. 用 `results` 整批取数，带 project_id、sim_batch_id。summary 读预声明指标，state 加 node_ids 和 components 读末态，query 加 metrics 补查。条件保持不变，按 next_cursor 翻页，勿逐行调用 aw_read_result。未核验或缺失值不能当作零。编号遗失用 status 不带编号找回。用户要求补算时，用 run 和当前修订、代次、来源 source_sim_batch_id、case_ids，必要时 replacement_rows 替换完整行，重新预检和授权。

占槽返回 `BUSY` 且 `context.state=prepared` 时，原预检单保留至原到期时间。待槽释放后按上面的编号和摘要重新申请，仍需的批准须重新取得。`reason_code=slot_quarantined` 时请用户确认旧计算进程已退出，再重启计算宿主并复核记录。

每行限时 1–600 秒，单次运行最多保存 2,560,000 个数值，整批最多 10,240,000 个。整批共用一个运行槽，串行读取冻结输入。正式修改初值和参数请用 `aw-model-review` 的合并预览。

## 读数与时间窗

- 全厂状态用 `aw_read_result(mode="state",run_id)`，可带 `object_id`、`index` 或 `time_h`。指定节点批读时用 `mode="rows",metric="node",object_id,indices,components`。按原始索引取数，每次最多 2,048 个保存点、128 个组分。用相同条件和 `next_cursor` 翻页。
- 用 `mode="aggregate"` 计算单次运行中节点、排口或水力边的窗口统计。详见 `aw-long-run`。水力边按变换后的值读取。水温和水龄按各自的单位显示，排除在质量、库存、负荷和桑基图之外。

## 一次运行

1. 修改模型（`aw_update_model`），auto/full_auto 下回执的 `applied_revision` 就是新修订。
2. `aw_run(action="run", model_id=<overview.project_id>, expected_revision=<新修订>)`：一次完成预检和启动。`model_id` 是项目 ID，不是反应模型 ID。
3. 计算在后台进行。启动后结束本轮或继续做不依赖结果的事，不要调用 `status` 轮询，也不要用 bash sleep 等待；完成后会话会收到「background job aw-sim-… finished」通知。
4. 收到成功通知后直接 `aw_read_result`。失败通知（如 `WORKER_FAILED`）再用 `aw_run(action="status", run_id)` 看原因。

预检常见问题：

| 回执 | 处理 |
| --- | --- |
| `MISSING_INITIAL` | `context.missing` 列出全部缺项，用一次 `fill_missing_initials(id=project,node_ids,values)` 补齐，排口一般填 0。 |
| 计算组件未安装 | `aw_run(action="environment")` 确认后 `setup`。 |
| 确认单过期 | 预检约 10 分钟有效；隔了很久再启动时重新 `run`。 |
| `REVISION_CONFLICT` | 工程师或画布改动了项目，重读概览后用当前修订。 |
| 积分出现微小负值 | 减小 `max_step_h`、提高精度，或把硬开关改成平滑因子后重跑。 |

## 多工况对比

对比 N 个工况时，每个工况只需要「改模型 → run」两次调用；最后一次性读取对比：

1. 基准工况运行完成后，`aw_run(action="save_scenario", run_id, job_sha256, name)` 命名保存（`job_sha256` 在 run 回执中）。
2. 改参数：同版本多池用 `batch_override`，进水、流量、运行设置用 `preview`。
3. `run` 下一个工况，完成后同样 `save_scenario`。
4. 全部完成后用一次 `aw_read_result` 加 `compare_run_ids`（最多 5 个）读同一排口、同一保存点的各工况读数；`compare_scenarios` 列出各工况方程、参数和来源的差别。
5. 实验结束后，把项目恢复到用户选定的运行点，并说明当前修订对应哪个工况。

## 读结果的顺序

- 先 `mode=summary` 看终值和峰值，判断是否稳定、是否有异常节点。
- 读多个指标时按组分调用，每次用 `mode=point` 加 `compare_run_ids` 覆盖全部工况，或用 `mode=frame` 一次读一个保存点全部节点。不要对每个节点、每个工况逐个 `point`。
- 看趋势用 `mode=curve`（最多 120 点），需要精确逐点值再用 `rows` 加 `from_h`、`to_h` 截取。
- 解释某物质的来龙去脉用 `mode=sankey`；合计量（总氮、总 COD）先确认项目里有合成量。
- 工程量（t/h、kg/t、库存、反应量）用 `mode=engineering`，报告里写明来源公式和假设。
- 稳态判断：比较末段两个保存点的变化量，或看 `summary` 的峰值与终值。

回答时引用 run_id 前 8 位、保存点、时间、单位和对照差值，把数值整理成表格，不重复粘贴原始回执。
