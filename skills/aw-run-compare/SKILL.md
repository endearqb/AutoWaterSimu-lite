---
name: aw-run-compare
description: 在 AutoWaterSimu 运行仿真、做多工况参数对比或读取比较结果时使用，给出最少调用的运行循环、工况保存和结果查询方法。
---

# 运行和工况对比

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
