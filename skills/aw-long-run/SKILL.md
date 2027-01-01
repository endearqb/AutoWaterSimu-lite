---
name: aw-long-run
description: 在 AutoWaterSimu 做多日、长周期分段仿真，按保存点预算切进水表，检查父子段衔接，从已成功的保存点接续，汇总时间窗均值、负荷、超限和分位数。也适用于只检查两段是否同工况，或只统计已有运行。
---

# 长周期运行与时间窗统计

先区分用户需要方案、查已有结果、检查衔接，还是明确要分段运行。只做方案时不写项目。已有成功运行可直接跳到统计。只查衔接时只读，不发起运行预检或修改。各段沿用当前项目的授权和确认流程，用户拒绝或取消即停止。

## 确定段长与切点

1. 用 `aw_read_model(view="overview")` 核对当前 `project_id`、`revision`、`generation`。检查 `capacity.settings` 的求解和保存设置。按 `aw-model-review` 查进水列、单位、来源摘要和时间轴。对已有进水表用 `aw_read_model(view="object",object_id=进水节点,time_h=原表绝对小时)` 读 `nodes[0].forcing.lookup.index`。若为 null，查 `before` 和 `after`，选可用的共同切点或与用户核对。非等距采样不能按平均间隔推算。
2. 用 `aw_read_model(view="capacity",plan={hours,steps_per_hour})` 核对 `planned.within_budget`、`save_points` 和 `saved_values`。每段含起点，共 `hours × steps_per_hour + 1` 个保存点。优先用能满足预算和进水覆盖的最长整段。切点同时落在保存点及每份原始进水表的样本上。保留求解方法、容差、最大步长和保存频率。实际超时秒数与模拟小时数分开。
3. 只在用户授权改动时，按 `aw-model-review` 提交 `aw_update_model(mode="preview",topology=[…])`。进水原表只导入一次。有新增状态时在 `set_initials` 同时给出逐项 `values` 和 `units`，沿用用户确认的初值。时变进水对每个入口使用 `slice_forcing`，从 0 编号，首尾都包含，下一段从上一段末行开始。用 `set_run_settings` 设置段长，常数进水无需切片。详见[三天冷却水示例](references/segments.md)。
4. 等实际保存后重新核对修订和目录代次。复查水量、流量规则与覆盖时间。要恢复整表时，将起止索引设为 0 和原表总点数减一。不要用 `clear_forcing`，该操作会删除时序输入。

## 逐段运行

- 首段从模型初值启动，用 NumPy。后续取上一个已成功段的完整 `run_id`。调用 `aw_run(action="check_continuation", model_id, expected_revision, expected_generation, parent_run_id)`，省略 `parent_index` 默认末点。它是只读检查，不传 `request_id`。中点接续则指定原始点索引，截掉父段该点之后的统计，子段从对应原表样本开始。
- 核对 `compatible`、`parent`、`inlets`、`roundoff` 和 `issues`。若为 false，报告首个不匹配的实际值和修复提示。未证同源、工艺变化或播种均不能作为同工况整跑对照。不要用 `seed` 绕过 `PARENT_MODEL_CHANGED`。有意改变工艺时，按用户目标另做播种工况并说明继承范围。
- 按用户授权使用 `aw_run(action="run")`，复用核对过的项目、修订、父点和继承方式。只要求预检时用 `prepare`。收到后台通知后核对是否为 `succeeded`，记录原表绝对时段、运行编号、修订、父点、产物摘要和输运复核结果。
- 失败时报告最后成功段和原因。修复后从上一个成功保存点重新检查，保留所有未完成时段。
- 工艺变化后用户只想继承初值时，传 `parent_mode="seed"`。按内部节点 ID、组分、单位和计量基准匹配，核对继承节点和保留本项目初值的节点、组分。该结果仅用于新工况。
- 多组互不依赖的工况参考 `aw-run-compare` 的 `aw_batch`。依赖上一段保存点的序列逐段运行。

## 按相位读取原始点

先从冻结时间轴确定各相位的原始保存点索引。每场运行、每个节点分别调用 `aw_read_result(mode="rows",metric="node",run_id,expected_hash,object_id,indices,components)`。索引从 0 起算，每次 1–2048 项，组分名 1–128 项，两列各自去重。不要同时传 `component`、时间窗、定位或对照参数。各相位需要的组分不同时，分别列出所需索引与组分。

按传入顺序逐行核对 `index`、`time_h`、`values` 和 `selection.units`。原参数不变，用 `next_cursor` 续读直到为空。分段时先按运行取数，再转成全局时间并去掉共享边界。逐批统计只用指定相位的原始点，缺点不补零，分母过小的比例标为不可计算。

## 统计与合并

每次 `aw_read_result(mode="aggregate")` 指定一个成功的 `run_id`、`metric`（node 节点、effluent 排口、edge 水力边）、`object_id`、`component` 和 `statistics`。已知产物摘要用 `expected_hash` 锁定。可传段内小时 `from_h`、`to_h`，缺省整段。先将全局窗口与每段求交。核对单位、`selection.start/end`、原始点数与覆盖时长，缺读数的区间不得补零。

- `mean` 用各段 `numerator` 之和除以 `denominator` 之和。节点按时间，排口或边按流量。总权重为 0 时报告无均值。
- `total_load` 只对物料的排口或水流边求和。温度、水龄不计负荷或库存。
- `exceedance` 带同单位 `threshold`，按严格大于阈值计时，时长求和。同一切点两侧均有持续超限（前段 `ends_in_event` 与后段 `starts_in_event` 同时为真）才从次数总和中减 1。仅切点读数超限、相邻区间缺测时不合并。
- `quantile` 带 `p`（0–1），窗内原始保存点等权。跨段总体分位数须用 `mode="rows"` 分页取有效原始点，按绝对时间去掉共享边界后排序，在 `(n−1)p` 处线性插值。无法完整取数时只给各段分位数，禁止平均。
- 报告时间基准、各段来源、统计方法和有效覆盖。对照整跑时按绝对时间逐点对齐，给最大绝对差、发生时刻、均方根误差和最差段。
