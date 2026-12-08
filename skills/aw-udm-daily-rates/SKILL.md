---
name: aw-udm-daily-rates
description: 在 AutoWaterSimu 编写或排查日制动力学参数、每小时速率及重复除以 24 时，选择 UDM v2 的时间换算方式并核算数值。
---

# 把日速率用于按小时积分的 UDM

先从 `aw_read_model(object_id=实际池ID)` 读取该池草稿，核对参数来源中的原单位、覆盖值和整份草稿的 `time_conversion`。以下用示例参数 `k_d = 2.4 1/d` 和以 COD 计的底物 `S = 10 mg/L` 演示两种写法。

```json
{
  "schema_version": "udm_draft.v2",
  "name": "日制一阶衰减示例",
  "time_conversion": "compile_to_hours",
  "components": [{"name":"S","canonical":"S","unit":"mg/L","basis":"COD"}],
  "parameters": [{"name":"k_d","unit":"1/d","default_value":2.4,"source":"本例假设的日制一阶系数"}],
  "definitions": [],
  "processes": [{
    "name":"底物衰减",
    "rate_expr":"k_d*S",
    "rate_unit":"mg COD/(L*h)",
    "stoich_expr":{"S":-1}
  }]
}
```

| 时间换算方式 | 参数填值及单位 | 速率公式 | 本例初始速率 |
| --- | --- | --- | --- |
| `compile_to_hours` | `2.4`、`1/d` | `k_d*S` | 编译得到 0.1/h，速率为 1 mg COD/(L·h) |
| `explicit_in_rate` | `2.4`、`1/d` | `(k_d*S)/24` | 24 mg COD/(L·d) 除以 24，速率同为 1 mg COD/(L·h) |

若原式已在一个中间量里完成日到小时的换算，后续直接引用这个小时制中间量。原始单位已是 `1/h` 的参数也直接使用。本池覆盖值沿用参数声明的原单位。

用实际草稿修订调用 `aw_update_model(mode="udm_validate")`。若速率量纲报错，沿该行公式检查参数原单位、中间量和显式换算的位置，并用一个非零浓度手算每小时速率。两种写法的示例结果相同，矩阵中 `S:-1` 给出的浓度变化率为 −1 mg COD/(L·h)。

## UDM v2 速率表达式

公式可用本池组分、参数、前面已声明的中间量、数值及常数 `pi`、`e`。支持括号、一元正负号、`+`、`-`、`*`、`/`、`**` 和单个比较 `<`、`<=`、`>`、`>=`。加减和比较的两项须有相同量纲与计量基准。

| 写法 | 量纲与用途 |
| --- | --- |
| `abs(x)`、`sqrt(x)` | 绝对值保留量纲，平方根将量纲指数减半。 |
| `exp(x)`、`log(x)` | 输入无量纲。 |
| `pow(x,p)` | 幂指数使用无量纲数值常数。 |
| `min(x,y,…)`、`max(x,y,…)`、`clip(x,lo,hi)` | 极值项和上下界与输入同量纲。 |
| `where(condition,a,b)` | 条件无量纲，两个分支同量纲。例如用 `k*where(S>S_min,S,S_min)` 表达带阈值的速率，其中 `S_min` 与 `S` 同单位。 |

工具中 `project_id` 和计算预检的 `model_id` 都取自当前 `aw_read_model(view="overview")` 返回的 `project_id`。反应池定义有独立的模型标识。修改速率时以该池的节点 ID 和草稿修订定位，经校验和绑定后再预检运行。
