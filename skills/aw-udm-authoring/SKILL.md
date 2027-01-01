---
name: aw-udm-authoring
description: 在 AutoWaterSimu 为反应池编写、批量写入、校验和绑定 UDM 定义时使用，含 v2 字段、公式语法、量纲规则和多池绑定顺序，避免逐池重复提交。
---

# 编写和绑定 UDM 反应池

## 先读什么

1. `aw_read_model(view="overview")` 取 `project_id`、`revision`、`generation`。
2. `aw_read_model()` 不带 view，读项目组分 `components` 和 `reactor_drafts`。后者按池给出 `draft_revision`、`state`（none、draft、issues、validated、stale、applied）和已绑定版本，写草稿时用其中的 `draft_revision` 作为 `expected_draft_revision`。
3. 只有要看某池现有方程或 `dependency_changes` 时，才用 `object_id` 读该池。

不要为了查公式语法去读插件或计算引擎源码，本文件和校验回执里的 `issues` 已经给出规则和定位。

## v2 草稿结构

```json
{
  "schema_version": "udm_draft.v2",
  "name": "底物限制生长示例",
  "time_conversion": "compile_to_hours",
  "components": [
    {"name":"S","canonical":"S","unit":"mg/L","basis":"COD"},
    {"name":"X","canonical":"X","unit":"mg/L","basis":"COD"}
  ],
  "parameters": [
    {"name":"mu_max","unit":"1/d","default_value":4.8,"source":"本例假设的最大比增长速率"},
    {"name":"K_S","unit":"mg COD/L","default_value":10,"source":"本例假设的半饱和常数"},
    {"name":"Y","unit":"1","default_value":0.5,"source":"本例假设的产率"}
  ],
  "definitions": [
    {"name":"f_S","expr":"S/(K_S+S)","unit":"1"}
  ],
  "processes": [
    {"name":"生长","rate_expr":"mu_max*f_S*X","rate_unit":"mg COD/(L*h)","stoich_expr":{"X":1,"S":"-1/Y"}}
  ]
}
```

当 S、X 初值为 10、100 mg COD/L 时，`mu_max` 编译为 0.2 1/h，生长速率为 10 mg COD/(L·h)，S 和 X 的初始变化率依次为 −20、+10。

- `components[].canonical` 指向项目组分键，`name` 是本池公式里的局部名；`unit` 和 `basis` 是局部单位和计量基准。项目组分表的单位、基准可在诊断路径 `components.i.project_unit` 中定位。
- `parameters` 每项写 `source`；来源未知时 `default_value` 填 null，并告诉用户需要补充。日制参数用 `time_conversion` 处理，见 skill `aw-udm-daily-rates`。
- `definitions` 是按顺序声明的中间量，只能引用组分、参数和前面已声明的中间量；没有就写 `[]`。
- `stoich_expr` 的键是局部变量，值是数值或只含参数的表达式；系数乘本行速率须得到该组分的浓度/小时。跨基准时用带单位的参数换算，例如 `mol P/g P`。
- v2 省略 `conserve_mass` 或填 false。

## 公式语法

可用：组分、参数、中间量、数值、常数 `pi`、`e`；括号、一元正负号、`+ - * /`、`**`；单个比较 `<`、`<=`、`>`、`>=`；函数 `exp`、`log`、`sqrt`、`abs`、`pow(x,p)`、`min`、`max`、`clip(x,lo,hi)`、`where(cond,a,b)`。

- `^` 是异或，幂运算写 `x**0.667` 或 `pow(x,0.667)`；幂指数须为无量纲常数。
- `exp`、`log` 的参数须无量纲；加减和比较两侧须同量纲同基准；`where` 两个分支同量纲。与组分相加或比较的参数（半饱和常数、阈值）单位要写出同一基准，如 `mg COD/L`、`mg N/L`，只写 `mg/L` 会被判为量纲不同。
- 开关写成无量纲因子再乘速率，阈值用与组分同单位的参数，例如 `where(S_O>DO_sw,1,0)`，`DO_sw` 的单位为 `mg O2/L`。直接写 `S_O>0.15` 会因裸数字无量纲而报「相加减或比较的两项量纲不同」。也可用 Monod 型 `S/(K+S)` 平滑过渡。硬开关配大步长容易在阈值附近振荡或出现微小负值。
- 公式在本池初值和全零浓度处都要有定义，分母加半饱和常数，避免 `S/S`。
- 每个过程最多 512 字符、128 个语法节点。单份定义最多 128 个组分、128 个过程和 256 个参数，v2 可用 128 个中间量。草稿最大 256 KiB。
- 用 `set_components` 声明水温或水龄。设置 `quantity_class="intensive"` 和 `quantity="temperature"` 或 `"water_age"`，温度用 °C 或 K，水龄用 h。给出各节点的初值。强度量不参与物料反应计量。

## 写入和校验

`udm_draft` 保存后立即校验并返回 `issues`：`[]` 为通过，非空时按 `field` 和 `message` 修改后重写；`issues` 为 null 时看 `validation`：计算环境未就绪就先 `aw_run(action="environment")`、必要时 `setup`，再用 `udm_validate` 复核。`udm_validate` 只在草稿被工程师改过或校验过期时复核。

同一定义要用于多个池（例如 13 个 ASM 反应池、60 家门店）时，一次调用写全部池：

```json
{"mode":"udm_draft","project_id":"…","expected_revision":12,
 "candidate":{"schema_version":"udm_draft.v2","…":"…"},
 "targets":[{"node_id":"A1","expected_draft_revision":0},{"node_id":"A2","expected_draft_revision":0}]}
```

回执 `drafts` 逐池给出 `draft_revision` 和 `issues`，失败的池给出 `error` 和 `detail`，其余池已经保存。每次最多 32 个池，超过时分批。

## 一个定义还是多个定义

池间只是参数取值不同（距离系数、DO 设定、租金因子、促销系数）时，所有池共用一个定义，绑定后用 `batch_override` 设差异：`node_id` 填任一已绑定参考池，`overrides` 写参数名到数值（null 恢复定义值），用 `zone_id` 限定分区；须带 `expected_revision` 和 `expected_generation`。不同 `override` 的池仍是同一版本，可以一起绑定、一起改。

只有方程、组分映射或过程不同时才写不同定义。描述文字也属于定义，两份方程相同但 `name` 或 `description` 不同的草稿会被当成不同版本。

## 绑定顺序

`bind_model_version` 的 `targets` 须是同一定义、校验通过的草稿，每次最多 32 个池。校验结论只随本池依赖失效：草稿内容、项目组分的单位与基准、计量定义、本池容积和初值。绑定其他池、移动节点、改连线或其他池的数据都不影响它。

1. 按定义分组，每组批量 `udm_draft`（targets），各组都写完后逐组 `bind_model_version`，中间不必重存。
2. 校验结论在校验后 10 分钟或宿主重启后过期，过期的池在 `reactor_drafts` 中显示为 `draft`，绑定前用 `udm_validate` 或再次 `udm_draft` 复核。组多时写一组、绑一组。
3. 改了项目组分或某池初值、容积后，相关池变为 `stale`，核对 `dependency_changes` 后批量 `udm_draft` 带 `rebase=true`。
4. 有参数差异时最后统一 `batch_override`，按分区或参考池一次提交。

绑定返回 `binding_groups`，按定义和覆盖值列出池，核对数量即可，不必再逐池读回。

## 常见回执

| 回执 | 处理 |
| --- | --- |
| `DRAFT_CONFLICT` / 本池依赖已变化 | 用 `reactor_drafts` 的最新 `draft_revision`；草稿 `state=stale` 时核对 `dependency_changes` 后传 `rebase=true`。 |
| 所选反应池的定义版本不同 | 按定义分组，每组单独绑定。 |
| 需要重新校验 | 校验已过期，`udm_validate` 复核后再绑。 |
| 请选择 1–32 个不同的反应池 | 拆成每批不超过 32 个池。 |
| `^ 是异或` | 改用 `**` 或 `pow`。 |
| 速率量纲不一致 | 沿公式核对参数原单位、中间量和 `rate_unit`，用一个非零浓度手算每小时速率。 |
