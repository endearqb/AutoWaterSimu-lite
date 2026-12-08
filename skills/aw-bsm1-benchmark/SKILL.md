---
name: aw-bsm1-benchmark
description: 在 AutoWaterSimu 搭建或运行标准 BSM1 五池流程，做 100 天开环稳态、14 天旱天、雨天、暴雨续跑并对照 IWA 参考值核验时使用。
---

# 标准 BSM1 搭建、运行和核验

## 搭建

- 用户要求打开 Lite 自带示例时选用已绑定五池的 `udm_bsm1_example`（`aw_project(action="create")`）。空白项目（`authoring_mode=blank`）里手搭 BSM1 时，先用 `aw_read_model(view="catalog")` 读目录索引，按条目 `apply_catalog` 引入组分、初值、进水和沉降界面，首批只提议组分与设备节点，再分批连线、填初值。
- 十层二沉池界面用传质实例逐层连接，搭完用 `aw_read_model(view="transfer_chain", group_id, node_ids)` 按顺序核对，水量用 `view="hydraulics"` 核对。

## 运行顺序

1. 内置 UDM 示例已设置 2,400 h、每小时一个保存间隔和稀疏 BDF。用 `aw_run(action="run", model_id, expected_revision)` 预检并请求运行。成功后读取项目的实际 run_id 和保存点。
2. UDM 示例的天气续算使用 `parent_run_id` 和 `parent_index`。先确认相应的进水时序和 336 h 计算设置。旱天取百日稳态末点，雨天和暴雨均取旱天末点。
3. 对带标准五池模板标记的历史项目，旱天用 `steady_run_id`，雨天和暴雨传 `weather` 与 `dry_run_id`。

## 核验读法

- `mode=bsm1`：核对单个五池开环运行的上清、底流、十层 TSS，与 IWA 附录 4 的 108 项终值对照；手搭项目同时核对 2401 点模板全轨迹、9 个界面与库存，返回首个超限对象和时刻。
- `mode=bsm1_dry`、`bsm1_weather`：对照 IWA C 模型逐点核验出水氨氮和 TSS，返回 RMSE、最大误差和第 7–14 天流量加权均值；`anchor_index` 加 `limit=1` 定位单个保存点的氨氮、TSS、实际出水流量与参考流量。手搭项目从实际父点对照逐组分沉降参考，并单列 IWA C 曲线及附录 4 的偏差。
- `drift.max_percent_of_tolerance` 是最后 24 小时最大浓度变化占允许漂移的百分比，`drift.absolute_change` 带组分单位。
- 五池项目边界指标默认取上清，`object_id=waste` 为排泥，`*` 为全部排口。

回答时列出 run_id、保存点、时间、单位和与参考值的差值。
