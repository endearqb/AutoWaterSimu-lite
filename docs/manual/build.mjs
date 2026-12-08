// Builds docs/manual/index.html: one self-contained page that renders the plugin's own client
// components, CSS Modules and panel.css on DSH host theme tokens.
//   node docs/manual/build.mjs        (or: npm run manual)
// Run from the repository root after npm ci.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { thirdPartyNotices } from "../../scripts/third-party.mjs";
import { BUILD } from "../../shared/version.js";
import { recordScenes } from "./snapshot.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));

const scenes = recordScenes();
const result = await build({
  entryPoints: [here + "src/main.tsx"],
  bundle: true,
  write: false,
  metafile: true,
  outdir: here + "out",
  format: "iife",
  platform: "browser",
  jsx: "automatic",
  minify: true,
  legalComments: "eof",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
  plugins: [
    {
      name: "manual",
      setup(b) {
        // In DSH the host shares one built copy of the primitives; the manual takes the components
        // the plugin uses from the package sources (src/primitives.ts).
        b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: here + "src/primitives.ts" }));
        b.onResolve({ filter: /^manual:scenes$/ }, () => ({ path: "scenes", namespace: "manual" }));
        b.onLoad({ filter: /.*/, namespace: "manual" }, () => ({ contents: JSON.stringify(scenes), loader: "json" }));
      },
    },
  ],
});
const js = result.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css = result.outputFiles.find((f) => f.path.endsWith(".css")).text;
const theme = ["base.css", "design-platform.css", "focus.css", "scrollbar.css"]
  .map((f) => fs.readFileSync(here + "vendor/dsh-client-ui-theme/" + f, "utf8"))
  .join("\n");
const licenses = [
  fs.readFileSync(new URL("../../LICENSE", import.meta.url), "utf8"),
  fs.readFileSync(new URL("../../NOTICE", import.meta.url), "utf8"),
  fs.readFileSync(here + "vendor/dsh-client-ui-theme/LICENSE", "utf8"),
  thirdPartyNotices([result.metafile]),
].join("\n\n");
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AutoWaterSimu Lite 水处理建模 · 使用说明书 ${BUILD}</title>
<style>
/* @deepseek-ai/dsh-client-ui-theme 0.2.2-rc.2 (MIT) — DSH host tokens */
${theme}
</style>
<style>
${css}
</style>
</head>
<body>
<div id="root"></div>
<noscript>启用 JavaScript 可阅读交互说明书，也可以查看<a href="https://github.com/endearqb/AutoWaterSimu-lite#readme">仓库中的安装与运行步骤</a>。</noscript>
<script type="application/json" id="manual-licenses">${JSON.stringify(licenses).replaceAll("<", "\\u003c")}</script>
<script>${js.replaceAll("</script", "<\\/script")}</script>
</body>
</html>
`;
fs.writeFileSync(here + "index.html", html);
console.log("docs/manual/index.html", (html.length / 1024).toFixed(0) + " KiB");
