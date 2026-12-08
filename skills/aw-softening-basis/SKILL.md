---
name: aw-softening-basis
description: 在 AutoWaterSimu 建立软化池 UDM，或排查钙硬度、镁硬度、碱度的单位与计量矩阵时，使用以 CaCO₃ 计的示例。
---

# 软化池中的硬度和碱度

先用 `aw_read_model` 读取项目的 `components`，指定实际池的 `object_id` 可同时读到该池的初值、草稿和修订。按原始水质报告区分元素质量浓度和以 CaCO₃ 计的浓度。报告写「钙硬度 60 mg/L as CaCO₃」时，项目可以登记 `{ "key":"Ca", "label":"钙硬度", "unit":"mg/L as CaCO₃", "basis":"CaCO₃" }`，池中保留初值 60、局部单位 `mg/L` 和基准 `CaCO₃`。报告若写「60 mg Ca/L」，应按 Ca 登记，或先按明确的当量关系换算数值。

下面的 v2 草稿演示水相中碳酸钙净沉淀的一行矩阵。钙硬度和总碱度均以 CaCO₃ 计，每沉淀一份，两列各扣一份。本例假设速率与两者中的较低浓度成正比。镁参与项目绑定，在这一行的系数为零。

```json
{
  "schema_version": "udm_draft.v2",
  "name": "碳酸钙沉淀示例",
  "time_conversion": "compile_to_hours",
  "components": [
    {"name":"Ca","canonical":"Ca","unit":"mg/L","basis":"CaCO₃"},
    {"name":"Mg","canonical":"Mg","unit":"mg/L","basis":"CaCO₃"},
    {"name":"Alk","canonical":"Alk","unit":"mg/L","basis":"CaCO₃"}
  ],
  "parameters": [{"name":"k_ca","unit":"1/h","default_value":0.2,"source":"本例假设的一阶系数"}],
  "definitions": [],
  "processes": [{
    "name":"碳酸钙净沉淀",
    "rate_expr":"k_ca*min(Ca,Alk)",
    "rate_unit":"mg CaCO3/(L*h)",
    "stoich_expr":{"Ca":-1,"Alk":-1}
  }]
}
```

当钙硬度、镁硬度和碱度初值依次为 60、45、60 时，这一过程对三者的初始贡献依次为 −12、0、−12 mg/L/h，均以 CaCO₃ 计。实际项目应保留自己的全部组分及映射，按已有机理和来源填写投药、镁沉淀、固相及速率参数。

用 `aw_update_model(mode="udm_validate")` 复核已有草稿。诊断路径 `components.i.project_unit` 指向项目组分表，可在工作台点击初值旁的项目单位定位。`.unit` 和 `.basis` 指向该池的局部变量。只有确需编辑时才保存新草稿，校验通过后按工作台的审阅流程应用。
