import { registerDomainTools } from "./model-session.js";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { Fault } from "./projects.js";
import { indexedFields, queryFields } from "./results.js";
import { resultReceipt } from "./agent-receipt.js";
const numericFields = new Set(["from_h", "to_h", "time_h", "business_factor", "threshold", "p"]);
export function registerResults(ctx, runs, projects) {
  return registerDomainTools(ctx,
    defineTool({
      name: "aw_read_result",
      description:
        "只读查询已保存的仿真产物。运行完成通知或 aw_run status 给出 run_id（作为 A）。回答引用 run_id、保存点、时间、单位和对照差值。" +
        "省调用：对照 2–6 场运行用一次查询加 compare_run_ids（B–F 顺序最多 5 个，可配 compare_hashes），不要逐场调用；看全部节点用 frame，看时间过程用 curve，单个读数用 point；先看曲线再按需读具体保存点。" +
        "mode=point：metric=effluent 读排口（object_id 为排口 ID，* 为全部排口），node 读节点自身状态，edge 读水流边变换后的读数，load 读排口入边输送负荷 ΣQ(aC+b)，transfer 读传质通量；配 component 和 index 或 time_h。同样参数改 mode=evidence 核对入边流量和浓度变换。" +
        "mode=frame：component 加 index 或 time_h，一次读取该保存点全部节点浓度、水力边流量和传质通量。mode=state 一次读一个保存点全部节点的全部组分和容积（index 或 time_h，都不填为末点；object_id 可限一个节点），分段续算、核对整厂状态时用它，不要逐组分调 frame 或 point。mode=curve 读降采样到最多 120 点的时间曲线，rows 逐保存点分页读取（limit、cursor），两者都可用 from_h、to_h 截取时段。summary 查终值与峰值，udm 查冻结方程和参数，catalog 查节点、组分和计量表，inputs 比较冻结输入。" +
        "精确批读用 rows、metric=node、object_id、indices（1–2048 个原始索引，按传入顺序）和 components（1–128 个组分名），各自去重。仅单场，不传 component 或时间窗，按 next_cursor 翻页。" +
        "mode=aggregate 按单次运行、metric=node/effluent/edge、object_id、component、可选 from_h/to_h 统计。statistics 数组选择 mean、total_load、exceedance（必填 threshold）、quantile（必填 p 取 0–1）。节点均值按时长，排口及水流边按流量，分位取原始点，强度量不计负荷。" +
        "多组对照时每行 groups 与 compare_run_ids 同序，给出 index、time_h、value、delta（X−A）和 percent；comparisons 说明 ok、not_comparable 或 unavailable 及原因，status=ended 表示该组更早结束。" +
        "mode=sankey 解释某物质的来源和去向：component 或 composite（合成量 ID，如 TN）、index 或 time_h，可选 from_h 读累计量，object_id 为节点或分区 ID/名称，不填为全厂；selection 给出 residual、closure_percent 和 reaction_source。" +
        "mode=engineering 读单次运行一个保存点的工程量：object_id、component、index 或 time_h，metric 为 concentration、inventory、inflow、outflow、reaction（按冻结 UDM 复算）、throughput（t/h）、specific_load（kg/t，另传 product_outlet 或 product_edges 和 product_components）或 business_concentration（元/m³，必填正 business_factor 和 assumption）。" +
        "输送量和单位产品负荷可用 source_edges 代替排口。stoichiometric_estimate 不传 object_id、component，改传 quantity_label、assumption 和 estimate_terms（node_id 或 edge_id、component、有符号 factor）。外部估算须注明假设，固相净损失不能直接标为气体排放。自定义计量种类按运行冻结的计量表换算。" +
        "mode=transport 读通用水量、传质和库存的独立重放。bsm1、bsm1_dry、bsm1_weather 用于标准 BSM1 核验，参数和读法见 skill aw-bsm1-benchmark。",
      parameters: Object.fromEntries(
        queryFields.map((k) => [
          k,
          // DSH's value schema accepts array item types. The shared query gate checks bounds and duplicates.
          Object.hasOwn(indexedFields,k) ? {type:"array",items:{type:indexedFields[k].items.type}} :
          k === "estimate_terms" ? {type:"array",items:{type:"object",additionalProperties:false,properties:{
            node_id:{type:"string"},edge_id:{type:"string"},component:{type:"string",required:true},factor:{type:"number",required:true}}}} :
          ["statistics", "compare_run_ids", "compare_hashes", "product_components", "product_edges", "source_edges"].includes(k) ? { type: "array", items: { type: "string" } } : {
            type: numericFields.has(k)
              ? "number"
              : ["index", "anchor_index", "limit"].includes(k)
                ? "integer"
                : "string",
            ...(k === "run_id" ? { required: true } : {}),
          },
        ]),
      ),
      output: {
        schema: {
          oneOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: {
                ok: { type: "boolean", const: true, required: true },
                mode: { type: "string", required: true },
                sources: {
                  type: "array",
                  items: { type: "object", additionalProperties: true },
                  required: true,
                },
                rows: {
                  type: "array",
                  items: { type: "object", additionalProperties: true },
                  required: true,
                },
                returned_rows: { type: "integer", required: true },
                total_rows: { type: "integer", required: true },
                truncated: { type: "boolean", required: true },
                next_cursor: {
                  oneOf: [{ type: "string" }, { type: "null" }],
                  required: true,
                },
                page_start: { type: "integer", required: true },
                selection: { type: "object", additionalProperties: true },
                comparisons: {
                  type: "array",
                  items: { type: "object", additionalProperties: true },
                },
                frame: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    index: { type: "integer", required: true },
                    b_index: { type: "integer" },
                    groups: {
                      type: "array",
                      items: { type: "object", additionalProperties: true },
                    },
                    time_h: { type: "number", required: true },
                    count: { type: "integer", required: true },
                    start_h: { type: "number", required: true },
                    end_h: { type: "number", required: true },
                    component: { type: "string", required: true },
                    unit: { type: "string", required: true },
                    flow_unit: { type: "string", required: true },
                    quantity_class: {type:"string"},
                    quantity_kind: {type:"object",additionalProperties:true},
                    transfer_unit: { type: "string", required: true },
                    range: {
                      required: true,
                      oneOf: [
                        { type: "null" },
                        {
                          type: "object",
                          additionalProperties: false,
                          properties: {
                            lo: { type: "number", required: true },
                            hi: { type: "number", required: true },
                            positive_lo: { oneOf: [{ type: "number" }, { type: "null" }], required: true },
                          },
                        },
                      ],
                    },
                  },
                },
                benchmark: { type: "object", additionalProperties: true },
                window_points: { type: "integer" },
                point: { type: "object", additionalProperties: true },
              },
            },
            {
              type: "object",
              additionalProperties: false,
              properties: {
                ok: { type: "boolean", const: false, required: true },
                error: { type: "string", required: true },
                detail: { type: "string", required: true },
              },
            },
          ],
        },
        render: (_, v) => [{ type: "text", text: JSON.stringify(resultReceipt(v)) }],
      },
      async execute(args, exec) {
        try {
          return await runs.query(projects.session(exec.agent.id), "run-result", args, exec.signal);
        } catch (e) {
          return {
            ok: false,
            error: e instanceof Fault ? e.code : "RESULT_UNAVAILABLE",
            detail:
              e instanceof Fault ? e.message.slice(0, 400) : "无法读取运行产物",
          };
        }
      },
    }),
  );
}
