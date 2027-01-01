---
name: aw-model-review
description: 在 DSH 的 AutoWaterSimu 工作台核对项目、设备和水力参数，预览模型修改，处理项目改名、从 ZIP 或 JSON 恢复项目、用户审批及修订冲突。
---

# 查询与审阅工作台模型

先用本会话的 `aw_read_model(view="overview")` 读取项目、修订、目录代次和授权模式。未绑定时请用户在本会话使用「开始建模」或「绑定项目」。只查状态时保持只读。

## 核对模型

- 用 `aw_read_model` 省略 `view` 读取节点、边、组分单位和分区。进水节点带 `time_h` 可按原表绝对小时查行号，未命中时检查 `forcing.lookup.before` 和 `after`。查具体对象用 `view="object"` 和 `object_id`。负荷涉及流量和浓度，目标不明确时先核对组分和要改变的量。
- 建图前用 `capacity` 和 `plan` 估算容量，用 `catalog` 查标准输入。改流量后用 `hydraulics` 检查水量，用 `transfer_chain`、`group_id` 和有序的 `node_ids` 检查传质链。
- 多池反应先看 `reactor_drafts`，只查状态或公式时停在读取。保存、校验、按池设值和绑定按 `aw-udm-authoring` 处理。自定义计量先按 `aw-custom-quantities` 核对库存、单位和换算来源。

## 从项目文件恢复副本

宿主所有者明确提供本机 ZIP 或 JSON 绝对路径并要求恢复时，先调用 `aw_project(action="list")`。再用同一工具传 `action="restore_file"`、`file_path`、`project_id`、`expected_revision=revision`、`expected_generation=generation`。不要读取或索取恢复码。`restore` 加 `target_id` 只恢复已归档项目。

报告预览中的运行、工况和草稿数量，等待用户审阅。确认后重新读取项目列表，用 `aw_run(action="status")` 和 `aw_run(action="list_scenarios")` 核对随包历史。普通导出 JSON 只含模型。恢复不启动计算。

## 正式保存初值和本池参数

用户要一次保存初值和指定反应池的参数覆盖时，在同一个 `aw_update_model(mode="preview")` 请求给出当前项目、修订、目录代次、带 `units` 的 `set_initials` 或初值的 `changes`，以及 `parameter_overrides` 数组。每项给 `node_id, parameter, unit, old_value, value`。核对旧覆盖值，`null` 表示没有覆盖或清除覆盖。合计不超过 32 项，先处理未应用的草稿。整单只保存一次，按原模式审阅和撤销。独立试算用 `aw_batch`，不要逐行保存项目。

## 修改与审批

1. 核对当前模式。用户只要建议时保持只读。`auto` 和 `full_auto` 都可能直接保存预览，只有用户可在工作台切换授权。
2. `aw_update_model(mode="preview")` 传 `project_id`、`expected_revision=revision`、`expected_generation=generation`。逐项提交对象类型、ID、字段、原值、新值、单位，涉及浓度时另给组分。每批合计最多 32 个操作。
3. 收到 `pending` 时概括改动并等待用户决定。用 `aw_read_model(view="review",proposal_id=…)` 查询原提案，收到 `applied` 后再按新修订继续。拒绝后停止，冲突或撤销后重读当前项目。合并修改会一起保存或撤销。
4. 项目改名先用 `aw_project(action="list")` 读取基线。用 `action="rename"`、`name` 和以上三个基线字段。新建用 `create` 和 `template_id`，复制、切换、归档和恢复指定 `target_id`。
