# Lite 0.3.1 与 DSH 0.4 兼容性回归

本轮在 macOS arm64 使用 Node.js 24.22.3、Python 3.11.15、NumPy 1.26.4 和 SciPy 1.16.1。保留 Apache-2.0 许可、开环建模和本地 CPU 求解器。DSH 和 Lite 分别维护版本号，项目备份格式仍为 v1。

## 升级范围

- [插件清单](../package.json) 和三个宿主依赖均采用 `^0.3.0-rc.2 || ^0.4.0-rc.1`。测试覆盖 `0.4.0`、`0.4.1`、`0.4.99` 的版本匹配，并排除 0.4.0 Alpha、0.5.x 和更高主版本。实测宿主见下表。
- 根据 [DSH 0.4.0-rc.1 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)，将自定义消息来源声明迁到 `@deepseek-ai/dsh-llm/types`。使用 [SDK 类型测试](../tests/dsh-types.ts) 检查提案消息和仿真任务类型，保留原生工具注册表。
- [工作台计算](../host/runs.js) 在启动时向 DSH 登记等待者，完成后由工作台显示结果。手动运行不会唤醒空闲对话。聊天中的 `aw_run` 保留 DSH 的完成通知。确认、停止和授权规则保持不变。
- [开发脚本](../scripts/dsh.mjs) 使用项目下的独立宿主，沿用原开发数据目录。旧开发环境需重新运行 `npm run setup:dsh`，无需清理项目目录。

## 验证记录

| 场景 | 结果 |
| --- | --- |
| DSH 0.4.0-rc.1 | 用插件管理器安装并启用本地包，验证从工作台进入对话、重新加载、离线计算、备份和恢复。另用 CLI 安装本地包和加载源码。 |
| DSH 0.3.0-rc.2 和 0.3.0-rc.5 | 两个隔离配置使用同一份本地包，验证离线计算、对照、备份和恢复。旧版 SDK 的提案消息、任务类型、工具和技能加载测试均通过。 |
| 同一配置升级 | 从 DSH 0.3.0-rc.5 和 Lite 0.3.0 升级到 DSH 0.4.0-rc.1 和 Lite 0.3.1。原会话授权可用，项目内容、项目标识和目录记录一致。 |
| 历史数据 | 恢复 Lite 0.3.0 生成的真实 ZIP，读取两份历史结果并重新导出。新包再次校验通过，原项目保持不变。 |
| [界面回归](../tests/verify-ui.mjs) | 无 API Key 的独立 Chrome 环境。覆盖示例预览、拒绝、确认、键盘操作、360 与 390 像素窄栏。导入离线计算包后连续运行两次，检查结果对照、手动计算未触发新对话、备份预览与恢复副本。 |
| [求解器](../tests/runtime-smoke.mjs) | 混合槽、开环 BSM1、一维及 3×3 沉淀池共 5,812 个采样点。除任务标识外，四份时间序列与 Lite 0.3.0 完全一致。BSM1 稳态参考值通过 108/108。 |
| 构建 | 干净副本按锁文件离线安装。41 项 Node 测试和 22 项 Python 测试通过。TypeScript 保留 64 条已知诊断，新增 0 条。手册、既有发布索引及打包检查通过。 |

本次使用 [DSH 0.4 系列候选版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1) 验证，尚未实测 0.4 正式版、Windows 桌面环境或在线模型调用。聊天工具与会话通知分流由本地自动化测试覆盖。

## 本地复测

按 [开发环境说明](../README.md#独立运行和测试-dsh) 准备 pnpm、Chrome 和 Python。以下示例在仓库根目录执行，`AW_LITE_UI_COMPUTE` 指向本平台离线包。

```sh
npm ci
npm run setup:dsh
npm run check
npm run manual
node scripts/check-plugin-index.mjs
python -m unittest discover -s core
AW_PYTHON="$(command -v python)" node tests/runtime-smoke.mjs
npm pack
export AW_LITE_UI_COMPUTE="$PWD/.runtime/macos/autowatersimu-lite-macos-arm64.zip"
node tests/verify-ui.mjs "$PWD/dsh-autowatersimu-lite-0.3.1.tgz"
node tests/verify-ui.mjs "$PWD/dsh-autowatersimu-lite-0.3.1.tgz" "$PWD/.runtime/manager-$(date +%s)" manager
```

本地候选包共 157 个文件，含 20 份 Python 源码、7 个技能及第三方许可。干净副本与工作区生成的包逐字节一致。SHA-256 为 `9cca88705c9bbbf3c863edbd36cc28761429edcdfba1f839f0d76bde322753d1`。
