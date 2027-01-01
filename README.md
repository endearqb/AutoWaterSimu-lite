# AutoWaterSimu Lite

在 DeepSeek Harness（DSH）里画水处理流程、编写 UDM 反应模型，用 NumPy 和 SciPy 在本机运行计算，并在结果画布中查看各池、各组分的时间序列。

可在浏览器中查看示例流程图，试用提案的确认、拒绝和重置。[在线使用说明书](https://endearqb.github.io/AutoWaterSimu-lite/)

## 0.4.0 开环建模与分析

- 单份 UDM 支持 128 个组分、128 个过程和 256 个参数。v2 支持 128 个中间量。草稿上限 256 KiB。公式编辑器按过程显示速率单位，并检查条件、比较、幂运算和函数参数。
- 水温支持 °C 或 K，水龄以小时计。两者随水流混合，水龄随时间增长。质量账、累计负荷和桑基图只统计物料。
- [模型审查](skills/aw-model-review/SKILL.md)可查单个对象、进水原表行号和提案状态。初值和逐池参数可以合并审阅，一次保存、一起撤销。
- [长周期续算](skills/aw-long-run/SKILL.md)可复用进水原表、检查两段的切点。工艺改变后可选择仅继承匹配的初值。单次运行仍限 600 秒、256 万个保存值。
- [独立工况试算](skills/aw-run-compare/SKILL.md)通过对话工具 `aw_batch` 传入最多 64 行、32 列。各行共用冻结基准，整批预检和确认后串行运行。可停止、补算、汇总并随完整备份恢复。试算保留正式项目中的参数。
- 在单次结果卡片的「时间窗统计」查看均值、累计负荷、超限时长与次数、P95 等分位数。可按节点批读最多 2,048 个保存点、128 个组分。运行历史和 A–F 对照菜单均按 20 条加载更早记录。

## 计算可靠性

从 0.2.2 起，UDM 和传质表达式的极小分母按原符号保护，零取正。稀疏 BDF 在保存点逐轮比较，仅接受相邻两轮有效且达到目标精度的解。可在运行记录中展开容差、误差和求值次数。旧结果缺少的逐轮信息显示为“未记录”。

0.2.3 增加了项目目录、改名和恢复凭据的中断回滚。切换项目或改变授权后需要重新预检，归档和恢复始终需确认。共享计算环境由宿主所有者安装、修复或导入。含闭环控制字段的项目在导入前会提示不兼容项。

## 0.3.0 完整备份与恢复

在已打开的工作台里，点画布顶部的 **新建**，根据需要选择操作。

| 目的 | 入口 | 内容 |
|---|---|---|
| 分享或导入模型 | 导出项目 / 导入副本 | 模型 JSON，普通导入上限 4 MiB |
| 迁移整个项目 | 完整备份（ZIP） / 从备份恢复副本 | 单个项目的模型、修订、布局、UDM 版本和绑定、已保存草稿、命名工况、冻结输入和核验通过的历史结果 |
| 重新连接原工作区 | `/绑定项目` | 使用原工作区最新的 `恢复项目.json`，内含恢复码，请妥善保管 |

1. 保存编辑和草稿，等运行结束。由宿主所有者选择 **完整备份（ZIP）**。备份不会收集其他项目、会话凭据、恢复码、授权、写锁或运行日志。失败任务保留状态和冻结输入，排除残留结果。
2. 在目标工作区打开项目。首次使用可先建空白 UDM 项目。点 **从备份恢复副本**，选择 ZIP 或备份 JSON。核对文件名、来源、源项目 ID、修订、草稿、工况和历史结果数。也可以在当前对话中明确给出本机绝对路径，让助手用 `aw_project(action="restore_file", file_path=…)` 发起预览。
3. 由宿主所有者点 **确认恢复副本**。系统重新核对文件，在新项目 ID 下保存并切换，原项目保留。同名项目在选择框中显示 ID 末六位。所有自动应用模式都需要这次确认。拒绝或核验失败会保留当前项目。
4. 可直接查看历史曲线和原始保存点。草稿需重新核对、保存和校验才能应用。恢复不触发计算，继续计算前请重新预检。

备份和解包后内容各限 256 MiB，最多 4,096 个文件。模型和冻结输入单文件上限 8 MiB，时间序列 64 MiB，运行、工况、结果回执和清单各 1 MiB，草稿文件 256 KiB。原有草稿内容和求解规模限制保持不变。备份含项目数据，未加密。清单与 SHA-256 用于核验完整性，无法证明来源，请只恢复可信文件。兼容读取部分无 Lite 清单的 v1 纯开环备份，已实测完整版 0.29.3 混合槽样例。闭环配置和不支持的版本会被拒绝。

也可在 Lite 仓库根目录用[备份脚本](scripts/project-backup.mjs)生成 ZIP 或 JSON。参数依次为含 `model.json` 的单个项目目录和新的输出文件路径。工作区首个项目通常位于 `w_…`，其他项目位于其下的 `p_…`。脚本以只读方式访问源文件，遇到同名输出会停止。

```sh
npm run backup -- "/path/to/project" "/path/to/backup.zip"
npm run backup -- "/path/to/project" "/path/to/backup.json"
```

## 在 DSH 安装

Lite `0.4.0` 支持 DSH `0.4.x`，同时兼容 `0.3.x`。安装范围为 `^0.3.0-rc.2 || ^0.4.0-rc.1`。本版界面回归使用 DSH `0.4.0-rc.1`。后续正式版按版本范围匹配，尚未逐版实测。

升级时沿用原项目目录和计算环境，可直接恢复 Lite `0.3.0` 和 `0.3.1` 创建的完整备份。在工作台手动运行时，完成通知由工作台接收，不会自动发起模型对话。通过聊天工具启动的计算仍由 DSH 回报。Lite 只提供开环建模和 NumPy/SciPy CPU 计算。桌面版自带 Node.js，开发和 Web CLI 需要 Node.js `^24.22.3 || >=26.13.1`。

本地验证可按下方步骤运行 `npm run dev`。如果已有本地安装包，在包所在目录运行 `dsh plugin --profile web add "$PWD/dsh-autowatersimu-lite-0.4.0.tgz"`。使用 npm、市场或索引安装时，请先核对发布版本与宿主要求。

在社区市场 DSH Market 搜索 `AutoWaterSimu` 即可找到插件。[市场详情页](https://dsh.market/?plugin=endearqb%2FAutoWaterSimu-lite)

1. 打开 DSH 的「插件」→「添加插件」，粘贴下面的仓库地址，安装后启用插件。Lite 和完整版使用相同的建模命令；在一个 profile 中启用其中一个即可。

   ```text
   https://github.com/endearqb/AutoWaterSimu-lite
   ```

2. 输入 `/开始建模`，选择「空白 UDM 项目」。也可以从左侧的 **AutoWaterSimu Lite** 进入工作台。
3. 打开画布顶部的 **新建 → 示例 → UDM开环BSM1项目 → 确认新建并切换**。每次确认都会创建独立的可编辑副本。示例含 5 个绑定反应模型的生化池、10 层二沉池和 28 条连线。[下载示例 JSON](examples/UDM开环BSM1项目.json)
4. 首次计算时由宿主所有者点 **准备计算环境**。插件按平台从 GitHub Releases 下载计算清单指定的 CPython、NumPy 和 SciPy，并校验 SHA-256。就绪后点 **预检运行 → 确认运行**。示例默认运行 100 天，每小时保存一次，共 2,401 个保存点。以后可离线运行。

仓库自带已构建的客户端和校验器。受管计算包支持 Apple Silicon Mac（macOS 12 或更高）和 Windows x64，使用 Python 3.11.15、NumPy 1.26.4 和 SciPy 1.16.1。网络受限时可从发布页取得本平台的 ZIP，在工作台选择「离线计算包」。[发布下载](https://github.com/endearqb/AutoWaterSimu-lite/releases/latest)

### 选择示例

「新建」中保留「空白 UDM 项目」。展开「示例」后选择项目，先查看流程和计算规模，再确认新建独立副本。

| 示例 | 适合查看 | 默认运行 |
| --- | --- | --- |
| UDM开环BSM1项目 | 五池、十层二沉池、内回流和污泥回流 | 100 天，2,401 个保存点 |
| [一维沉淀池（十层 Takács）](skills/aw-clarifier-setup/assets/clarifier-1d.json) | L5 进泥、垂向浓度与九个沉降界面 | 24 小时，289 个保存点 |
| [二维沉淀池（3×3）](skills/aw-clarifier-setup/assets/clarifier-3x3.json) | 九格配水、沉降和弥散的合成算例 | 24 小时，2,881 个保存点 |
| 混合槽 | 进水、混合槽和排口的物料衡算 | 4 小时，241 个保存点 |

[沉淀池建模技能](skills/aw-clarifier-setup/SKILL.md)说明如何选型、核算颗粒分流和库存，以及如何用一维预跑结果标定三区。示例参数用于演示。预检时项目快照和计算输入各限 8 MiB，超过时请减少时序数据。

### 从 npm 安装

在已有的 `web` profile 中运行以下命令即可从 [npm](https://www.npmjs.com/package/dsh-autowatersimu-lite) 安装，无需添加自定义索引。

```sh
dsh plugin --profile web add dsh-autowatersimu-lite
```

已启用 DSH Plugin Hub 的用户可在「插件中心」搜索 `AutoWaterSimu`。看到发布仓库为 `endearqb/AutoWaterSimu-lite` 的条目后，点击「安装」并启用。[查看收录进度](https://github.com/dshplugin/dsh-plugin-hub/issues/1067)

### 旧版 DSH

仍在使用 DSH `0.3.0-rc.1` 时，请安装 Lite `0.2.0`。

```sh
dsh plugin --profile web add github:endearqb/AutoWaterSimu-lite#v0.2.0
```

使用 DSH `0.2.2-rc.2` 至 `0.2.2-rc.5` 或 `0.2.3-alpha.2` 至 `0.2.3-alpha.4` 时，可用 GitHub 标签安装旧版 Lite `0.1.1`。

```sh
dsh plugin --profile web add github:endearqb/AutoWaterSimu-lite#v0.1.1
```

### 从「发现」安装

1. 在「插件 → 实验性插件」启用「自定义插件索引」。
2. 进入「发现 → 添加索引源」，粘贴本项目维护的索引地址。每个 DSH profile 只需添加一次。

   ```text
   https://endearqb.github.io/AutoWaterSimu-lite/index.json
   ```

3. 搜索 **AutoWaterSimu Lite** 或 **BSM1**，点击「安装」，在确认框中核对版本、GitHub 仓库和提交后安装，再启用插件。[DSH 插件索引说明](https://deepseek-harness.github.io/deepseek-harness/guide/plugin-market)

## 开发和验证

使用符合上述版本要求的 Node.js，在仓库根目录执行以下命令。常规检查涵盖 ESLint、TypeScript 历史诊断基线、构建、DSH 工具注册、附件读取、示例创建及数值显示回归。

```sh
npm ci
npm run check
```

### 独立运行和测试 DSH

在 Lite 仓库根目录执行 `npm ci` 后，准备好 pnpm，再运行以下命令。UI 测试还需要本机安装 Google Chrome。

```sh
npm run setup:dsh  # 首次使用、从 DSH 0.3 升级或清理工具链后执行
npm run dev        # 启动开发宿主，按 Ctrl+C 停止
npm run test:ui    # 用独立宿主和 Chrome 验证当前构建
```

`setup:dsh` 把 DSH `0.4.0-rc.1` 安装到本仓库的 `.runtime/dsh04-tools/`，不会更新系统 CLI 或桌面版。两个启动命令只使用这里的 CLI，每次都会重新构建 Lite。常规 `npm run check` 无需安装宿主。

- 开发宿主使用 `aw-lite-dev` profile，默认端口 `35846`，可通过 `AW_LITE_DEV_PORT` 调整。开发数据保存在 `.runtime/dev-current/`，项目位于其下的 `dsh/autowatersimu-lite/projects/`。清理工具链时请保留开发数据。
- UI 测试每次使用新的 `.runtime/ui-*/` 目录、`lite-test` profile 和空闲端口，验证示例项目的拒绝、确认、重新加载、键盘操作和窄栏布局。截图和 `checks.json` 保存在该次测试目录中。将环境变量 `AW_LITE_UI_COMPUTE` 设为本平台计算包 ZIP 路径，可额外验证离线自检、实际运行、双组结果对照、完整备份和恢复副本。
- 两个命令分别设置 `DSH_HOME`、`DSH_DOCUMENTS_HOME` 和 `DSH_AGENTS_HOME`，忽略外部的 `AW_PROJECT_ROOT`、`AW_PYTHON` 和 `AW_DSH_CLI` 等设置。可与完整版在不同端口同时运行。

### 说明书与求解器

运行 `npm run manual` 可生成离线说明书 `docs/manual/index.html`。主分支更新后，GitHub Pages 自动发布对应版本。[手册构建说明](docs/manual/README.md)

发布新稳定版后，在 `docs/plugin-index.json` 中添加该版的 Git 标签提交、GitHub Release 发布时间（Unix 秒）及该版声明的 `engines.dsh`。Pages 工作流会用 DSH 校验器检查索引，并核对 Git 标签及对应的包信息后发布。

单独运行求解器时，在 Python 3.11 虚拟环境中执行以下命令。

```sh
python -m pip install -r core/requirements.txt
cd core
python -m unittest
python -m numpy_core cases/udm_series.json udm.npz
```

维护者在仓库根目录执行以下命令可重建平台 ZIP 和计算清单。将目标参数换成 `windows-x64` 可构建 Windows 包。构建器从固定来源获取解释器和 wheel，并校验下载摘要。发布时提交同一版本的 `shared/compute-manifest*.json` 和 `lib/` 构建结果，将 ZIP 上传到对应标签的 GitHub Release。

```sh
python3.11 scripts/build-runtime.py macos-arm64 --cache .runtime/inputs --out .runtime/macos --tag v0.1.0
node tests/runtime-smoke.mjs .runtime/macos/autowatersimu-lite-macos-arm64.zip
```

连接已有计算环境时，`AW_PYTHON` 可指向已装固定版 NumPy 和 SciPy 的 Python 3.11 解释器绝对路径。测试宿主请设置独立的 `DSH_HOME`。

## 许可与来源

Lite 自有代码及 AutoWaterSimu 衍生代码采用 Apache License 2.0。第三方 JavaScript 和科学计算库保留各自许可证，BSM1 数据的来源随文件记录。[许可证](LICENSE) · [来源](NOTICE) · [第三方声明](THIRD-PARTY-NOTICES.txt)

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
