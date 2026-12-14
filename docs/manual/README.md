# HTML 使用说明书

在浏览器中打开说明书即可查阅 14 章操作说明，体验 Lite 工作台、开始建模卡、示例预览、提案卡和对话回执。手机和窄窗口下目录收为顶部横条；触屏上先轻点画布再操作，滑动时页面照常滚动。[在线阅读](https://endearqb.github.io/AutoWaterSimu-lite/)

## 本地构建

在仓库根目录运行以下命令。

```sh
npm ci
npm run manual
```

用浏览器打开生成的 `docs/manual/index.html`。脚本、样式、示例和许可声明均内嵌在这一个文件中，可以离线使用。

- `snapshot.mjs` 在临时目录中调用 `host/projects.js`，记录混合槽、UDM 开环 BSM1、十层沉淀池示例、导入的 UDM 单池、沉淀池建模技能随附的四层预跑与等效三区算例、「新建 → 示例 → 二维沉淀池」的预览，以及提案和示例预览在确认、拒绝前后的工作台状态。
- `src/host.tsx` 调用客户端的 `apply(ctx)` 取得实际注册的组件，用示例状态应答页面里的操作。计算和项目保存需在 DSH 中执行。
- `build.mjs` 用 esbuild 打包页面并内联 DSH 主题。主分支每次更新时，GitHub Actions 重新构建并将生成的 HTML 发布到 GitHub Pages。

## 来源

本手册沿用 AutoWaterSimu 说明书（源提交 `39d1017`）的章节、交互与版式，安装说明和示例取自本仓库。

- `vendor/dsh-client-ui-theme/` 保存 `@deepseek-ai/dsh-client-ui-theme@0.3.0-rc.2` 的主题样式和 MIT 许可证。[主题许可证](vendor/dsh-client-ui-theme/LICENSE)
- `src/primitives.ts` 从已安装的 `@deepseek-ai/dsh-client-ui-primitives` 开发依赖导入工作台使用的组件。构建时会收集实际打入页面的第三方许可。
