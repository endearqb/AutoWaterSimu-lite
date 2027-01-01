import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { liteHost, repo, runtime } from "../scripts/dsh.mjs";
import manifest from "../package.json" with { type: "json" };
const [spec = repo, outPath, mode] = process.argv.slice(2);
const useManager = mode === "manager";
const computeZip = process.env.AW_LITE_UI_COMPUTE;
fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
const dir = outPath ? path.resolve(outPath) : fs.mkdtempSync(path.join(runtime, "ui-"));
if (outPath) fs.mkdirSync(dir, { mode: 0o700 });
console.log("UI 验证目录", dir);
const projectDir = path.join(dir, "workspace");
fs.mkdirSync(projectDir);
async function until(f, ms = 16000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await f();
    if (result) return result;
    await wait(150);
  }
  throw Error("Timeout for " + f.toString().slice(0, 180));
}
let host,
  chrome,
  browser,
  context,
  stage = "profile";
try {
  const dsh = liteHost(dir, "lite-test");
  const { version, profileDir } = dsh;
  stage = "install";
  if (!useManager) dsh.install(spec);
  function checkInstalled() {
    const installed = path.join(profileDir, "node_modules", manifest.name);
    const mf = JSON.parse(fs.readFileSync(path.join(installed, "package.json")));
    assert.equal(mf.name, manifest.name);
    assert.equal(mf.version, manifest.version);
    if (spec === repo) assert.equal(fs.realpathSync(installed), fs.realpathSync(repo));
    assert(fs.existsSync(path.join(installed, "examples", "UDM开环BSM1项目.json")));
    assert(fs.existsSync(path.join(installed, "skills", "aw-clarifier-setup", "SKILL.md")));
    assert(dsh.config().includes(manifest.name));
    console.log("DSH", version, "installed", mf.name, mf.version);
  }
  if (!useManager) checkInstalled();
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = String(server.address().port);
  await new Promise((resolve) => server.close(resolve));
  stage = "boot";
  host = dsh.start(port, ["ignore", "pipe", "pipe"]);
  let address,
    startup = "";
  const chunk = (data) => {
    startup = (startup + data.toString()).slice(-16000);
    address ??= startup.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s]*/)?.[0];
  };
  host.stdout.on("data", chunk);
  host.stderr.on("data", chunk);
  const url = await until(() => {
    if (host.exitCode != null) throw Error("Host exited " + host.exitCode);
    return address;
  }, 55000);
  chrome = await chromium.launchServer({ headless: true, channel: "chrome", host: "127.0.0.1" });
  // On macOS the Chrome updater can inherit stderr. Playwright waits for pipe
  // closure even after Chrome exits. Release only our reader after that exit.
  const child = chrome.process();
  child.once("exit", () => child.stderr?.destroy());
  browser = await chromium.connect(chrome.wsEndpoint());
  context = await browser.newContext({
    locale: "zh-CN",
    colorScheme: "light",
    viewport: { width: 1490, height: 920 },
  });
  await context.addInitScript((folder) => {
    globalThis.__DSH_DIRECTORY_PICKER__ = { pick: async () => folder };
  }, projectDir);
  const p = await context.newPage();
  p.setDefaultTimeout(13000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  async function dismissAccount() {
    const popup = p
      .getByRole("dialog")
      .filter({ has: p.getByRole("button", { name: "登录", exact: true }) })
      .last();
    if (await popup.isVisible()) {
      await p.locator("body").click({ position: { x: 2, y: 2 }, trial: true });
      if (await popup.isVisible()) await p.keyboard.press("Escape");
    }
  }
  const button = (name) => p.getByRole("button", { name, exact: true }).last();
  const section = p.locator(".aw-workspace:visible").last();
  const enter = async () => {
    const right = button("打开右侧边栏");
    if (await right.isVisible()) await right.click();
    if (await section.isVisible()) return;
    const guide = p.getByRole("button", { name: /水处理建模.*编辑进水/ }).last();
    if (!(await guide.isVisible()) && (await button("新标签页").isVisible()))
      await button("新标签页").click();
    await guide.or(section).first().waitFor();
    if (!(await section.isVisible())) await guide.press("Enter");
    await section.waitFor();
  };
  stage = "onboard";
  await p.goto(url);
  const dialog = p.getByRole("dialog");
  const addKey = dialog.getByRole("button", { name: "添加 API Key", exact: true }),
    defer = dialog.getByRole("button", { name: /稍后|跳过|暂不|先体验/ }).last();
  await p.addLocatorHandler(addKey, () => addKey.click(), {});
  await p.addLocatorHandler(defer, () => defer.click(), {});
  await button("继续").click();
  const right = button("打开右侧边栏");
  await until(async () => (await right.isVisible()) || (await button("添加工作区").isVisible()));
  // DSH can show "Add workspace" before its default workspace finishes loading.
  // Creating another workspace during that transition closes the active tab.
  if (!(await right.isVisible())) {
    try { await right.waitFor({ timeout: 3000 }); }
    catch (e) { if (e.name !== "TimeoutError") throw e; }
  }
  if (!(await right.isVisible())) {
    await button("添加工作区").click();
    const folder = p.getByRole("dialog", { name: "选择工作区目录" });
    await right.or(folder).first().waitFor();
    if (await folder.isVisible()) await folder.getByRole("button", { name: "打开", exact: true }).click();
  }
  await right.waitFor();
  if (useManager) {
    stage = "manager";
    await button("插件").click();
    await button("添加插件").click();
    const field = p
      .getByRole("textbox", { name: "包名或地址" })
      .or(p.getByPlaceholder("例如 dsh-plugin-whale-pet"))
      .first();
    await field.fill(spec);
    await button("安装").click();
    try {
      await button("立即启用").waitFor({ timeout: 160000 });
    } catch {
      throw Error("插件管理器未能完成安装");
    }
    await button("立即启用").click();
    // Activation updates the profile asynchronously. Wait for the sidebar entry first.
    await button("AutoWaterSimu Lite").click();
    checkInstalled();
    const start = button("开始建模");
    if (await start.isVisible()) await start.click();
  } else {
    await wait(650);
    await dismissAccount();
  }
  if (!(await section.isVisible())) await enter();
  stage = "blank";
  assert.equal(await section.getAttribute("data-build"), manifest.version);
  await section.getByRole("button", { name: "空白 UDM 项目", exact: true }).press("Enter");
  const select = section.getByRole("combobox", { name: "当前项目", exact: true });
  await select.waitFor();
  const original = await select.inputValue();
  const example = "UDM开环BSM1项目";
  const columns = [
    { name: "一维沉淀池（十层 Takács）", id: "clarifier_1d", nodes: 13 },
    { name: "二维沉淀池（3×3）", id: "clarifier_3x3", nodes: 12 },
  ];
  const verifyBounds = async (canvas) => {
    await until(() => canvas.evaluate(el => {
      const box = el.getBoundingClientRect();
      const bars = [...el.closest(".aw-workspace").querySelectorAll("[data-aw-fit]")];
      const top = Math.max(box.top, ...bars.filter(e => e.dataset.awFit === "top").map(e => e.getBoundingClientRect().bottom));
      const bottom = Math.min(box.bottom, ...bars.filter(e => e.dataset.awFit === "bottom" && e.offsetHeight).map(e => e.getBoundingClientRect().top));
      const nodes = [...el.querySelectorAll(".react-flow__node")];
      return nodes.length > 0 && nodes.every(n => {
        const r = n.getBoundingClientRect();
        return r.width && r.left >= box.left - 1 && r.right <= box.right + 1 &&
          r.top >= top - 1 && r.bottom <= bottom + 1;
      });
    }));
  };
  const action = async () => {
    const create = section.getByRole("button", { name: "新建", exact: true });
    await until(async () => await create.isEnabled());
    await create.press("Enter");
    const menu = p.getByRole("menu").last();
    await menu.waitFor();
    for (const name of ["标准 BSM1 五池流程", "新建 UDM 单池", "新建 UDM 双池", "新建十层闭路"])
      assert.equal(await menu.getByRole("menuitem", { name, exact: true }).count(), 0);
    assert.equal(await menu.getByRole("menuitem", { name: "空白 UDM 项目", exact: true }).count(), 1);
    assert.equal(await menu.getByRole("menuitem", { name: /闭环|导出流程图|智能布局/ }).count(), 0);
    const arrange = menu.getByRole("menuitem", { name: "整理流程图", exact: true });
    assert.equal(await arrange.getAttribute("aria-haspopup"), null);
    await menu.getByRole("menuitem", { name: "示例", exact: true }).press("ArrowRight");
    const examples = p.getByRole("menu").filter({ has: p.getByRole("menuitem", { name: example, exact: true }) }).last();
    await examples.waitFor();
    assert.deepEqual(await examples.getByRole("menuitem").allTextContents(),
      [example, ...columns.map(c => c.name), "混合槽"]);
    return examples;
  };
  stage = "menu";
  let menu = await action();
  await menu.screenshot({ path: path.join(dir, "menu.png") });
  await menu.getByRole("menuitem", { name: example, exact: true }).press("Enter");
  const confirm = section.getByRole("button", { name: "确认新建并切换", exact: true });
  await confirm.waitFor();
  await section.getByRole("img", { name: /5 个反应池串联，接 10 层二沉池/ }).waitFor();
  assert.equal(await select.inputValue(), original);
  await section.getByRole("button", { name: "拒绝", exact: true }).press("Enter");
  await confirm.waitFor({ state: "hidden" });
  assert.equal(await select.inputValue(), original);
  for (const c of columns) {
    stage = c.id;
    const before = await select.inputValue();
    menu = await action();
    await menu.getByRole("menuitem", { name: c.name, exact: true }).press("Enter");
    await section.getByRole("img", { name: c.name + "水流方向", exact: true }).waitFor();
    await section.screenshot({ path: path.join(dir, c.id + "-review.png"), animations: "disabled" });
    assert.equal(await select.inputValue(), before);
    await confirm.press("Enter");
    await until(async () => (await select.inputValue()) !== before);
    await until(async () => (await section.locator(".react-flow__node").count()) === c.nodes);
    await section.getByRole("button", { name: "预检运行", exact: true }).waitFor();
    if (c.id === "clarifier_1d") {
      await section.evaluate(el => { el.style.maxHeight = "480px"; });
      await section.getByRole("button", { name: "适配全图", exact: true }).click();
      await verifyBounds(section.locator('[aria-label="工艺画布"]'));
      await section.evaluate(el => { el.style.maxHeight = ""; });
    }
  }
  stage = "create";
  const previous = await select.inputValue();
  menu = await action();
  await menu.getByRole("menuitem", { name: example, exact: true }).press("Enter");
  await confirm.press("Enter");
  await until(async () => (await select.inputValue()) !== previous);
  const active = await select.inputValue();
  await until(async () => (await section.locator(".react-flow__node").count()) === 18);
  await wait(1300);
  await dismissAccount();
  const fit = section.getByRole("button", { name: "适配全图", exact: true });
  await fit.click();
  await wait(400);
  await section.screenshot({ path: path.join(dir, "example.png"), animations: "disabled" });
  if (useManager) {
    // DSH reloads the conversation, so first carry the full-page project into its sidebar.
    stage = "continue in chat";
    await button("在对话中继续").click();
    await p.locator("[data-sidebar-right-session] .aw-workspace:visible").waitFor();
    assert.equal(await select.inputValue(), active);
  }
  stage = "reload";
  await p.reload();
  await select.waitFor();
  assert.equal(await select.inputValue(), active);
  stage = "narrow";
  await wait(1000);
  await dismissAccount();
  await p.emulateMedia({ colorScheme: "dark" });
  await section.evaluate((el) => {
    el.style.width = "390px";
    el.style.maxWidth = "390px";
    el.style.boxSizing = "border-box";
  });
  const width = await section.evaluate((el) => ({ visible: el.clientWidth, total: el.scrollWidth }));
  assert(width.visible <= 390 && width.total <= width.visible + 1, JSON.stringify(width));
  menu = await action();
  await menu.getByRole("menuitem", { name: example, exact: true }).press("Enter");
  await confirm.waitFor();
  await wait(500);
  await dismissAccount();
  await confirm.waitFor();
  await section.screenshot({ path: path.join(dir, "narrow-review.png"), animations: "disabled" });
  await section.getByRole("button", { name: "拒绝", exact: true }).press("Enter");
  await confirm.waitFor({ state: "hidden" });
  await section.evaluate(el => { el.style.width = "360px"; });
  const views = section.getByRole("navigation", { name: "工作区视图" });
  await until(async () => (await views.locator("button svg:visible").count()) === 2);
  assert(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await verifyBounds(section.locator('[aria-label="工艺画布"]'));
  await section.screenshot({ path: path.join(dir, "icons.png"), animations: "disabled" });

  // Optional end-to-end check with a platform-specific local Lite runtime.
  if (computeZip) {
    stage = "offline setup";
    const setup = section.getByRole("button", { name: /^计算环境 · / });
    await setup.press("Enter");
    await section.getByLabel("离线计算包", {exact:true}).setInputFiles(computeZip);
    await button("确认导入计算包").click();
    // The host can remount the sidebar during a long offline installation.
    // Check the persistent status first and reopen the details if needed.
    await section.getByRole("button", { name: "计算环境 · 已就绪", exact: true }).waitFor({timeout:120000});
    if (await setup.getAttribute("aria-expanded") === "false") await setup.press("Enter");
    await section.getByText("NumPy/SciPy 自检已通过").waitFor();
    await setup.press("Enter");
    const column = columns[0];
    await select.selectOption({ label: column.name });
    await until(async () => (await section.locator(".react-flow__node").count()) === column.nodes);
    for (let i = 1; i <= 2; i++) {
      stage = "DSH run " + i;
      await button("预检运行").click();
      await button("确认运行").click({timeout:45000});
      await section.getByRole("slider", { name: /^时间/ }).waitFor({timeout:90000});
      if (i === 1) {
        await button("模型").click();
        await button("运行记录").waitFor();
        await section.screenshot({ path: path.join(dir, "run-bar.png"), animations: "disabled" });
      }
    }
    stage = "saved window statistics";
    const tab=async name=>{
      const item=section.getByRole("tab",{name,exact:true});
      if (await item.isVisible()) return item.click();
      await section.getByRole("button",{name:"更多",exact:true}).click();
      await p.getByRole("menuitem",{name,exact:true}).click();
    };
    await tab("时间窗统计");
    const stats=section.getByRole("region",{name:"时间窗统计"});
    await stats.getByText("P95",{exact:true}).waitFor();
    await section.getByRole("spinbutton",{name:/超限阈值/}).fill("1");
    await button("计算统计").click();
    await stats.getByText(/^超过 1 /).waitFor();
    stage = "engineering draft";
    await tab("工程读数");
    const metric = section.getByRole("combobox",{name:"指标",exact:true});
    await metric.selectOption("business_concentration");
    const assumption = section.getByRole("textbox",{name:"换算假设与来源"});
    await assumption.fill("回归测试");
    await tab("曲线");
    await tab("工程读数");
    assert.equal(await assumption.inputValue(),"回归测试");
    await tab("曲线");
    stage = "compare";
    await button("对照").click();
    await p.getByRole("menuitem").first().click();
    await p.keyboard.press("Escape");
    await section.getByRole("button", {name:/^对照运行 B/}).waitFor();
    await button("关闭结果卡片").click();
    const result = section.locator('[aria-label="结果画布"]');
    await result.getByRole("button", { name: "适配全图" }).click();
    await verifyBounds(result);
    await until(() => result.evaluate(el => {
      const layers = [...el.querySelectorAll(".react-flow__node[data-id^=L]")]
        .map(node => node.getBoundingClientRect()).sort((a, b) => a.y - b.y);
      return layers.length === 10 && layers.every((r, i) => !i || r.top >= layers[i-1].bottom);
    }));
    await section.screenshot({path: path.join(dir, "compare.png"), animations: "disabled"});
    assert.equal(await p.getByText("后台任务状态更新", {exact:true}).count(), 0, "A workbench run woke the chat");
    assert.equal(await p.getByText("MISSING_CREDENTIAL", {exact:true}).count(), 0, "Offline run requested an API key");
    console.log("Verified offline runtime, two DSH runs without chat wakeups and ten non-overlapping comparison rows.");
    stage = "backup download";
    await button("模型").click();
    const source = await select.inputValue();
    const projectItem = async name => {
      await section.getByRole("button",{name:"新建",exact:true}).press("Enter");
      await p.getByRole("menuitem",{name,exact:true}).press("Enter");
    };
    const downloaded = p.waitForEvent("download");
    await projectItem("完整备份（ZIP）");
    const archive = path.join(dir,"项目完整备份.zip");
    await (await downloaded).saveAs(archive);
    assert.equal(fs.readFileSync(archive).readUInt32LE(0),0x04034b50);
    const preview = section.getByRole("region",{name:"项目操作预览"});
    const restore = button("确认恢复副本");
    for (const accept of [false,true]) {
      stage = accept ? "backup confirmation" : "backup preview and rejection";
      const picker = p.waitForEvent("filechooser");
      await projectItem("从备份恢复副本");
      await (await picker).setFiles(archive);
      await restore.waitFor();
      assert.equal(await select.inputValue(),source);
      const summary = await preview.innerText();
      assert(summary.includes(source) && summary.includes("2 份已核验结果") && summary.includes("2 条运行记录"),summary);
      const diagram = preview.getByRole("img",{name:column.name+"水流方向",exact:true});
      assert(await diagram.evaluate(el=>el.getBoundingClientRect().width <= el.parentElement.clientWidth+1));
      if (!accept) {
        await section.screenshot({path:path.join(dir,"backup-preview.png"),animations:"disabled"});
        await button("拒绝").press("Enter");
        await restore.waitFor({state:"hidden"});
        assert.equal(await select.inputValue(),source);
      }
    }
    await restore.press("Enter");
    await until(async () => (await select.inputValue()) !== source);
    await until(async () => (await section.locator(".react-flow__node").count()) === column.nodes);
    const selected = await select.inputValue();
    assert((await select.locator("option:checked").innerText()).includes(selected.slice(-6)));
    await button("运行记录").click();
    const history = section.getByRole("region",{name:"运行记录面板"});
    await until(async () => (await history.getByRole("listitem").count()) === 2);
    await history.getByText(/289 个保存点/).waitFor();
    stage = "continuation check";
    await history.getByRole("button",{name:"检查衔接"}).click();
    await history.getByText("同工况衔接通过").waitFor();
    await history.getByLabel("继承方式").selectOption("seed");
    await history.getByRole("button",{name:"检查衔接"}).click();
    await history.getByText("仅继承初值，无法作为整跑对照").waitFor();
    console.log("Verified full backup download, rejection, restore to a new project and two verified results.");
  }
  assert.deepEqual(errors, []);
  console.log(
    "Verified blank, menu, rejection, confirmation, 1D/3×3 clarifiers, 18-node BSM1, reload, 360/390px dark sidebar and keyboard.",
  );
  fs.writeFileSync(
    path.join(dir, "checks.json"),
    JSON.stringify(
      {
        dsh: version,
        plugin: manifest.version,
        example,
        networkInstall: spec.startsWith("https://"),
        nodes: 18,
        clarifiers: columns,
        compute: !!computeZip,
        narrow: width,
      },
      null,
      2,
    ) + "\n",
  );
} catch (e) {
  const failed = browser?.contexts()[0]?.pages()[0];
  if (failed) await failed.screenshot({path: path.join(dir, "failure.png")}).catch(() => {});
  console.error(
    "Failed at",
    stage,
    String(e.message)
      .replace(/https?:\/\/\S+/g, "[URL]")
      .slice(0, 2100),
  );
  process.exitCode = 1;
} finally {
  try {
    // Finish file chooser and download cleanup before closing Chrome. A stuck
    // browser must not keep the isolated DSH host alive indefinitely.
    const closeBrowser = async () => {
      try {
        await context?.close();
        await browser?.close();
      } finally {
        await chrome?.close();
      }
    };
    const timeout = wait(15000,"timeout",{ref:false});
    if (await Promise.race([closeBrowser(),timeout]) === "timeout") {
      console.error("Chrome did not finish UI test cleanup within 15 seconds");
      process.exitCode = 1;
      await chrome?.kill();
    }
  } finally {
    if (host && host.exitCode === null && !host.signalCode) {
      const exit = once(host, "exit");
      // DSH allows five seconds for shutdown. Fail explicitly if the isolated
      // host outlives this grace period, then clean up only our own child.
      const retry = setTimeout(() => {
        console.error("DSH test host still running 10 seconds after SIGTERM");
        process.exitCode = 1;
        host.kill("SIGTERM");
      }, 10000);
      const stop = setTimeout(() => host.kill("SIGKILL"), 20000);
      try {
        host.kill("SIGTERM");
        await exit;
      } finally {
        clearTimeout(retry);
        clearTimeout(stop);
      }
    }
  }
}
