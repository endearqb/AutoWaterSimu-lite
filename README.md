# AutoWaterSimu Lite

在 DeepSeek Harness（DSH）里画水处理流程、编写 UDM 反应模型，用 NumPy 和 SciPy 在本机运行计算，并在结果画布中查看各池、各组分的时间序列。

可在浏览器中查看示例流程图，试用提案的确认、拒绝和重置。[在线使用说明书](https://endearqb.github.io/AutoWaterSimu-lite/)

## 在 DSH 安装

在社区市场 DSH Market 搜索 `AutoWaterSimu` 即可找到插件。[市场详情页](https://dsh.market/?plugin=endearqb%2FAutoWaterSimu-lite)

1. 打开 DSH 的「插件」→「添加插件」，粘贴下面的仓库地址，安装后启用插件。Lite 和完整版使用相同的建模命令；在一个 profile 中启用其中一个即可。

   ```text
   https://github.com/endearqb/AutoWaterSimu-lite
   ```

2. 输入 `/开始建模`，选择「空白 UDM 项目」。也可以从左侧的 **AutoWaterSimu Lite** 进入工作台。
3. 打开画布顶部的 **新建 → UDM开环BSM1项目 → 确认新建并切换**。每次确认都会创建独立的可编辑副本。示例含 5 个绑定反应模型的生化池、10 层二沉池和 28 条连线。[下载示例 JSON](examples/UDM开环BSM1项目.json)
4. 首次计算时点 **准备计算环境**。插件按平台从 GitHub Releases 下载计算清单指定的 CPython、NumPy 和 SciPy，并校验 SHA-256。就绪后点 **预检运行 → 确认运行**。示例默认运行 100 天，每小时保存一次，共 2,401 个保存点。以后可离线运行。

### 从 npm 安装

在已有的 `web` profile 中运行以下命令即可从 [npm](https://www.npmjs.com/package/dsh-autowatersimu-lite) 安装，无需添加自定义索引。

```sh
dsh plugin --profile web add dsh-autowatersimu-lite
```

已启用 DSH Plugin Hub 的用户可在「插件中心」搜索 `AutoWaterSimu`。看到发布仓库为 `endearqb/AutoWaterSimu-lite` 的条目后，点击「安装」并启用。[查看收录进度](https://github.com/dshplugin/dsh-plugin-hub/issues/1067)

如果目录尚未同步或 npm 新版本仍在等待期内，可以用 GitHub 标签安装同一版本。

```sh
dsh plugin --profile web add github:endearqb/AutoWaterSimu-lite#v0.1.1
```

插件兼容范围为 DSH `0.2.2-rc.2` 至 `0.2.2-rc.5` 或 `0.2.3-alpha.2` 至 `0.2.3-alpha.4`。仓库自带已构建的客户端和校验器。受管计算包支持 Apple Silicon Mac（macOS 12 或更高）和 Windows x64，使用 Python 3.11.15、NumPy 1.26.4 和 SciPy 1.16.1。网络受限时可从发布页取得本平台的 ZIP，在工作台选择「离线计算包」。[发布下载](https://github.com/endearqb/AutoWaterSimu-lite/releases/latest)

### 从「发现」安装

1. 在「插件 → 实验性插件」启用「自定义插件索引」。
2. 进入「发现 → 添加索引源」，粘贴本项目维护的索引地址。每个 DSH profile 只需添加一次。

   ```text
   https://endearqb.github.io/AutoWaterSimu-lite/index.json
   ```

3. 搜索 **AutoWaterSimu Lite** 或 **BSM1**，点击「安装」，在确认框中核对版本、GitHub 仓库和提交后安装，再启用插件。[DSH 插件索引说明](https://deepseek-harness.github.io/deepseek-harness/guide/plugin-market)

## 开发和验证

使用 Node.js ≥24.9，在仓库根目录执行以下命令。常规检查涵盖 ESLint、已有 TypeScript 诊断基线、构建和示例项目创建回归。

```sh
npm ci
npm run check
```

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
