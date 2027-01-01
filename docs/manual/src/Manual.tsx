// AutoWaterSimu Lite 使用说明书. Every figure renders the plugin client (see host.tsx).
import React, { useEffect, useRef, useState } from "react";
import { devDependencies, engines } from "../../../package.json";
import { BUILD } from "../../../shared/version.js";
import GuideCard from "../../../client/GuideCard";
import { CopyButton } from "../../../client/CopyText";
import { SegmentedControl, Tag } from "./primitives";
import { ModelToolRow, StartCommandRow } from "./host";
import Live, { type Callout } from "./Live";
import css from "./Manual.module.css";

const DSH = devDependencies["@deepseek-ai/dsh-tools"];
const repo = "https://github.com/endearqb/AutoWaterSimu-lite";
const npmInstall = "dsh plugin --profile web add dsh-autowatersimu-lite";
const pluginIndex = "https://endearqb.github.io/AutoWaterSimu-lite/index.json";

const chapters = [
  ["overview", "概览"],
  ["install", "安装与计算环境"],
  ["entry", "打开工作台"],
  ["examples", "示例项目"],
  ["clarifier", "沉淀池建模技能"],
  ["tour", "认识工作台"],
  ["canvas", "工艺画布"],
  ["agent", "与 Agent 协作"],
  ["prompts", "示例提问"],
  ["udm", "UDM 反应模型"],
  ["run", "预检与运行"],
  ["results", "结果与对照"],
  ["projects", "项目与恢复"],
  ["faq", "常见问题"],
] as const;

const tour: Callout[] = [
  { selector: '[aria-label="展开节点面板"]', label: "节点", detail: "拖入或点击添加入口、混合单元、UDM 反应单元、出口" },
  { selector: '[aria-label="工艺数据"]', label: "数据", detail: "节点、连线、组分、合成量、用词的表格编辑" },
  { selector: 'select[aria-label="当前项目"]', label: "当前项目", detail: "切换项目，右侧「新建」可导入、导出、完整备份和恢复副本" },
  { selector: 'select[aria-label="Agent 模式"]', label: "Agent 模式", detail: "每次确认 · 自动应用 · 全自动（含运行）" },
  { selector: 'nav[aria-label="工作区视图"]', label: "模型 / 结果", detail: "切换工艺画布与结果画布" },
  { selector: '[aria-label^="计算环境 ·"]', label: "计算环境", detail: "准备、自检、导入离线计算包、导出脱敏诊断" },
  { selector: '[aria-label="运行设置"]', label: "运行设置", detail: "时长、步数、积分方法、命名工况" },
  { selector: '[aria-label="预检运行"]', label: "预检运行", detail: "生成冻结输入和确认单，确认后才求解" },
  { selector: ".react-flow__controls", label: "缩放与适配全图", detail: "视口只存在本机浏览器，不产生修订" },
];

const skillDir = repo + "/blob/main/skills/aw-clarifier-setup/";

const clarifierFits = [
  ["检查进出水、截留率是否自洽", "单点水量和质量核算", "不推算动态库存"],
  ["复现给定去除率，比较初沉后可用碳源", "已有源池的两支出口，或一个有容积的槽", "可配 UDM；给定的出水目标不能验证预测能力"],
  ["表达储泥、泥区反应，降低多工况计算量", "进料区 F、澄清区 C、泥区 B，宜先用一维标定", "不直接求泥面，按独立工况误差限定用途"],
  ["预测回流浓度、垂向分布、暴雨跑泥", "一维分层，可在部分或全部层加 UDM", "需要几何、沉降曲线和工况依据"],
] as const;

const clarifierAssets = [
  ["clarifier-single.json", "单槽分流", "反应后按出口负荷份额分配"],
  ["clarifier-layers.json", "一维四层预跑", "L2 进料，含合成一级消耗"],
  ["clarifier-zones.json", "等效三区", "由四层预跑标定，可与上一例配对核对"],
  ["clarifier-1d.json", "一维十层 Takács", "与「新建 → 示例」中的一维沉淀池相同"],
  ["clarifier-3x3.json", "二维 3×3", "与「新建 → 示例」中的二维沉淀池相同"],
] as const;

const zoneFormula = `XF = Xf + G_F/Qf
Vb = [M − VF·XF − (V−VF)·Xe] / (Xu − Xe)
Vc = V − VF − Vb
K  = [Qe·(XF − Xe) + G_C] / Xe
泥区复核  Qu·(XF − Xu) + K·Xe + G_B = 0`;

const installTag = (version: string) => `dsh plugin --profile web add github:endearqb/AutoWaterSimu-lite#v${version}`;

const examples = [
  { name: "UDM开环BSM1项目", shows: "五池、十层二沉池、内回流和污泥回流", run: "100 天", points: "2,401" },
  { name: "一维沉淀池（十层 Takács）", shows: "L5 进泥、垂向浓度与九个沉降界面", run: "24 小时", points: "289" },
  { name: "二维沉淀池（3×3）", shows: "九格配水、沉降和弥散的合成算例", run: "24 小时", points: "2,881" },
  { name: "混合槽", shows: "进水、混合槽和排口的物料衡算", run: "4 小时", points: "241" },
];

const skills = [
  ["aw-udm-authoring", "编写、批量写入、校验和绑定 UDM"],
  ["aw-clarifier-setup", "沉淀池选型、颗粒分流与库存核算、一维预跑标定三区，见下一章"],
  ["aw-bsm1-benchmark", "BSM1 五池流程与 IWA 参考值核验"],
  ["aw-model-review", "按对象或提案审查模型，合并保存初值与逐池参数"],
  ["aw-long-run", "进水原表切片、分段衔接与跨段统计"],
  ["aw-run-compare", "独立工况批量试算、补算、命名工况与结果比较"],
  ["aw-udm-daily-rates", "日制动力学参数与时间换算"],
  ["aw-softening-basis", "以 CaCO₃ 计的软化池计量"],
  ["aw-custom-quantities", "件、吨、元、kWh 等非水处理计量与用词"],
] as const;

const families = [
  { value: "material_balance", label: "物料衡算" },
  { value: "udm", label: "UDM" },
] as const;

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className={css.kbd}>{children}</kbd>;
}
function Prompt({ text }: { text: string }) {
  return (
    <span className={css.prompt}>
      <span>「{text}」</span>
      <CopyButton text={text} label="提问" />
    </span>
  );
}
function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className={css.section} aria-labelledby={id + "-h"}>
      <h2 id={id + "-h"}>{title}</h2>
      {children}
    </section>
  );
}

/** A conversation excerpt: the user's words and the plugin's rows that answer them. */
function Chat({ children }: { children: React.ReactNode }) {
  return <div className={css.chat}>{children}</div>;
}
function Said({ children }: { children: React.ReactNode }) {
  return <div className={css.said}>{children}</div>;
}
function Row({ children }: { children: React.ReactNode }) {
  return <div className={css.toolRow}>{children}</div>;
}
const reply = (value: object, mode: string, name = "mode") => ({
  args: { text: (key: string) => (key === name ? mode : undefined) },
  content: [{ type: "text", text: JSON.stringify(value) }],
});

/** GuideCard waits until it is on screen: it takes focus when it opens, as it does over the canvas. */
function GuideSpecimen() {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const [family, setFamily] = useState<string>("material_balance");
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.intersectionRatio > 0.6) && setShown(true), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <figure className={css.specimen}>
      <SegmentedControl id="guide-family" label="项目类型" value={family} options={families} onChange={setFamily} />
      <div ref={box} className={css.guideStage} id={"guide-family-" + family + "-panel"}>
        {shown && (
          <GuideCard family={family} project={families.find((f) => f.value === family)!.label + " 项目"}
            recovery="~/.dsh/autowatersimu-lite/projects/w_7d1c2a90-4b1e-4c55-9a51-2f0e6b3c8d10/恢复项目.json"
            onClose={() => setShown(false)} />
        )}
        {!shown && <span className={css.closed}>示例提问已关闭 · 在画布顶部「新建 → 示例提问与项目恢复」重新打开</span>}
      </div>
      <figcaption>「新建 ▾ → 示例提问与项目恢复」按当前项目类型给出提问，可一键复制到对话。</figcaption>
    </figure>
  );
}

export default function Manual({ dark, setDark }: { dark: boolean; setDark: (dark: boolean) => void }) {
  const proposalSession = "manual-proposal";
  const [current, setCurrent] = useState<string>("overview");
  const tocList = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = tocList.current;
    const link = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !link || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2, behavior: "smooth" });
  }, [current]);
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setCurrent(top.target.id);
      },
      { rootMargin: "-10% 0px -70% 0px" },
    );
    for (const [id] of chapters) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, []);
  return (
    <div className={css.page}>
      <header className={css.top}>
        <div className={css.brand}>
          <strong>AutoWaterSimu Lite</strong>
          <span>水处理建模 · 使用说明书</span>
        </div>
        <div className={css.topRight}>
          <Tag tone="info">{BUILD}</Tag>
          <span className={css.compat}>DSH {DSH}</span>
          <SegmentedControl id="theme" label="主题" value={dark ? "dark" : "light"}
            options={[{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }]}
            onChange={(v) => setDark(v === "dark")} className={css.theme} />
        </div>
      </header>

      <div className={css.body}>
        <nav className={css.toc} aria-label="目录">
          <ol ref={tocList}>
            {chapters.map(([id, title], i) => (
              <li key={id}>
                <a href={"#" + id} aria-current={current === id ? "location" : undefined}>
                  <span className={css.tocNum}>{String(i + 1).padStart(2, "0")}</span>
                  {title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <main className={css.main}>
          <section id="overview" className={css.hero} aria-labelledby="overview-h">
            <h1 id="overview-h">在 DSH 对话旁搭建水处理流程、编写反应动力学并在本机计算</h1>
            <p className={css.lead}>
              AutoWaterSimu Lite 是 DeepSeek Harness 的水处理建模插件。你可以在会话右栏画工艺流程图、编写自定义反应模型（UDM），用 NumPy/SciPy 在本机计算并对照多个工况。
              默认模式下，Agent 的修改经你确认后按修订保存。
            </p>
            <Live id="bsm1" scene="bsm1" pane="main" height={600} compact={440}
              caption="UDM开环BSM1项目含 R1–R5 五个反应池和十层二沉池。在图中可以拖动、缩放和点选节点。" />
            <ul className={css.features}>
              <li><strong>工艺画布</strong><span>拖拽建图、表格联动、多选分区，「整理流程图」保留手动摆位与手选端口。</span></li>
              <li><strong>通用 UDM</strong><span>Petersen 矩阵、速率公式、逐池参数覆盖与量纲校验，支持公式传质边。</span></li>
              <li><strong>四个示例</strong><span>开环 BSM1、一维与二维沉淀池、混合槽。先预览流程和计算规模，再新建独立副本。</span></li>
              <li><strong>时变进水与变容</strong><span>标准或自定义 CSV/TSV 进水序列，水量平衡预检，逐池「变容」。</span></li>
              <li><strong>六组同屏对照</strong><span>基准 A 与对照 B–F，曲线、质量账、物料去向、桑基图、热力图。</span></li>
              <li><strong>可追溯</strong><span>读数回到冻结运行的原始保存点，对话回执可直接打开。</span></li>
            </ul>
          </section>

          <Section id="install" title="安装与计算环境">
            <p>Lite {BUILD} 支持 DSH 0.4.x 和 0.3.x，安装范围为 <code>{engines.dsh}</code>。本版界面回归使用 DSH <code>{DSH}</code>。升级后可恢复 Lite 0.3.0 和 0.3.1 的完整备份。本版提供开环建模和 NumPy/SciPy CPU 计算。桌面版 DSH 自带 Node.js，使用 Web CLI 时需要 Node.js <code>{engines.node}</code>。首次计算时，插件从 GitHub Releases 下载本平台的 CPython 3.11、NumPy 和 SciPy，并校验 SHA-256，之后可离线运行。网络受限时可从<a href={repo + "/releases/latest"}>发布页</a>下载离线计算包。</p>
            <table className={css.table}>
              <thead><tr><th>平台</th><th>离线计算包</th></tr></thead>
              <tbody>
                <tr><td>Windows x64</td><td><code>autowatersimu-lite-windows-x64.zip</code></td></tr>
                <tr><td>Apple Silicon Mac（macOS 12+）</td><td><code>autowatersimu-lite-macos-arm64.zip</code></td></tr>
              </tbody>
            </table>
            <ol className={css.steps}>
              <li><strong>添加插件</strong>打开 DSH「插件 → 添加插件」，粘贴 <code>{repo}</code>，安装后点「立即启用」。<CopyButton text={repo} label="仓库地址" /></li>
              <li><strong>打开工作台</strong>在聊天框输入 <code>/开始建模</code>，或点左侧栏 <b>AutoWaterSimu Lite</b>。先选「空白 UDM 项目」，再点「新建 → 示例 → UDM开环BSM1项目 → 确认新建并切换」。</li>
              <li><strong>准备计算环境</strong>安装、修复或导入离线计算包需要宿主所有者操作。点底部运行条的「计算环境 → 准备计算环境」。使用离线 ZIP 时点「选择离线计算包…」，再点「确认导入计算包」，等待自检显示「已就绪」。</li>
              <li><strong>预检并运行</strong>「预检运行」核对冻结输入，项目快照与计算输入各限 8 MiB。点「确认运行」开始求解，完成后进入「结果」。</li>
            </ol>
            <p>使用 <a href="https://www.npmjs.com/package/dsh-autowatersimu-lite">npm 包</a>安装到已有的 <code>web</code> 配置时，无需添加索引。<code>{npmInstall}</code> <CopyButton text={npmInstall} label="安装命令" /></p>
            <p>已启用 DSH Plugin Hub 时，可在「插件中心」搜索 <b>AutoWaterSimu</b>，核对仓库为 <code>endearqb/AutoWaterSimu-lite</code> 后点击「安装」。如果尚未搜到，请使用上面的 GitHub 地址。<a href="https://github.com/dshplugin/dsh-plugin-hub/issues/1067">查看收录进度</a></p>
            <p>也可以从「发现」安装。先在「插件 → 实验性插件」打开「自定义插件索引」，再到「发现 → 添加索引源」粘贴<a href={pluginIndex}>本项目的索引地址</a>。搜索 <b>BSM1</b> 即可找到 AutoWaterSimu Lite。<CopyButton text={pluginIndex} label="索引地址" /></p>
            <aside className={css.note}>
              <strong>已安装完整版时</strong>
              Lite 与完整版共用建模命令，请在同一个 DSH 配置中只启用一版。
            </aside>
            <p className={css.muted}>仍在使用 DSH 0.3.0-rc.1 时，请安装 Lite 0.2.0。<code>{installTag("0.2.0")}</code> <CopyButton text={installTag("0.2.0")} label="Lite 0.2.0 安装命令" /></p>
            <p className={css.muted}>使用 DSH 0.2.2 / 0.2.3 测试版时，请安装 Lite 0.1.1。<code>{installTag("0.1.1")}</code> <CopyButton text={installTag("0.1.1")} label="Lite 0.1.1 安装命令" /></p>
          </Section>

          <Section id="entry" title="打开工作台">
            <table className={css.table}>
              <thead><tr><th>入口</th><th>作用</th></tr></thead>
              <tbody>
                <tr><td><code>/开始建模</code></td><td>选择空白 UDM、混合槽示例或导入模型，工作台自动绑定当前会话（旧写法 <code>/aw-new-workspace</code> 仍可回车使用）</td></tr>
                <tr><td><code>/绑定项目</code></td><td>选择本会话已有项目，或从「恢复项目.json」打开（旧写法 <code>/aw-bind</code>）</td></tr>
                <tr><td>左侧栏 <b>AutoWaterSimu Lite</b></td><td>打开大画布建模页。顶部「开始建模」可新建或切换已绑定会话，「在对话中继续」回到聊天。</td></tr>
              </tbody>
            </table>
            <div className={css.pair}>
              <Live id="start" scene={null} height={640}
                caption="右栏的「开始建模」卡。示例与导入在本说明书中不会创建项目。" />
              <div className={css.side}>
                <h3>开始建模卡</h3>
                <ul className={css.list}>
                  <li><b>用混合槽示例开始</b>：进水 → 混合槽 → 排口，三节点物料衡算。其他示例在工作台「新建 → 示例」。</li>
                  <li><b>空白 UDM 项目</b>：从空图搭建，自定义组分和反应。</li>
                  <li><b>导入模型</b>：拖入 AutoWaterSimu 导出的 <code>.json</code>，4 MiB 以内。</li>
                  <li><b>保存到</b>：默认位置，或「选择文件夹…」，插件在其中新建独立的 <code>w_&lt;UUID&gt;/</code>，模型、运行结果和「恢复项目.json」都在里面。</li>
                </ul>
                <h3>对话中的回执</h3>
                <Chat>
                  <Said>/开始建模</Said>
                  <Row><StartCommandRow sessionId="manual-start" node={{ outcome: { kind: "done" } }} /></Row>
                  <Said>读一下当前模型的概况</Said>
                  <Row>
                    <ModelToolRow callId="c1" toolName="aw_read_model" phase="result" sessionId="manual-mixed"
                      block={reply({ name: "三节点物料衡算", revision: 1 }, "overview", "view")} />
                  </Row>
                </Chat>
                <p className={css.muted}>工具调用显示为一行摘要，「打开工作台」把右栏切到对应项目。</p>
              </div>
            </div>
          </Section>

          <Section id="examples" title="示例项目">
            <p>「新建 → 示例」列出四个示例。选中后先在画布上预览流程和计算规模，点「确认新建并切换」才创建独立的可编辑副本；「拒绝」则留在原项目。</p>
            <table className={css.table}>
              <thead><tr><th>示例</th><th>适合查看</th><th>默认运行 · 保存点</th></tr></thead>
              <tbody>
                {examples.map((e) => (
                  <tr key={e.name}><td>{e.name}</td><td>{e.shows}</td><td className={css.num}><span className={css.nowrap}>{e.run}</span><br /><span className={css.points}>{e.points} 点</span></td></tr>
                ))}
              </tbody>
            </table>
            <div className={css.pair}>
              <Live id="example" scene="example" height={640} compact={560} resettable
                caption="二维沉淀池的预览卡：九格布局、水流方向与连线数。点「确认新建并切换」打开新项目。" />
              <Live id="layers" scene="layers" height={640} compact={560}
                caption="一维十层 Takács 示例从 L5 进泥，L1 排上清，L10 排底流。每 5 分钟保存一次。" />
            </div>
            <p>查看分层浓度时选一维，需要比较沿程与水深分布时再选二维。沉淀池示例采用合成工况，配水、沉速和弥散需要用现场数据校准。</p>
            <h3>随插件提供的技能</h3>
            <p>插件自带以下 Agent 技能，对话中提到相关任务时 Agent 会按需读取。</p>
            <dl className={css.skills}>
              {skills.map(([name, use]) => (
                <React.Fragment key={name}><dt><code>{name}</code></dt><dd>{use}</dd></React.Fragment>
              ))}
            </dl>
          </Section>

          <Section id="clarifier" title="沉淀池建模技能">
            <p>
              <code>aw-clarifier-setup</code> 随插件安装。对话涉及初沉池、二沉池、加药后固液分离、回流排泥或泥区反应时，Agent 会读取这项技能。
              只问选型、核算或方案对比时，Agent 不改项目；你要求建模后，它才按预览、确认的流程修改。随附参数仅用于方法演示，现场设计需用实测数据校准。
            </p>

            <h3>选型</h3>
            <p>出口分配、空间分区和反应范围分开选择，优先用能回答问题的最简结构。</p>
            <table className={css.table}>
              <thead><tr><th>目标</th><th>推荐结构</th><th>适用边界</th></tr></thead>
              <tbody>
                {clarifierFits.map(([goal, fit, limit]) => (
                  <tr key={goal}><td>{goal}</td><td>{fit}</td><td>{limit}</td></tr>
                ))}
              </tbody>
            </table>
            <p className={css.muted}>只有需要同时分析沿程与水深分布、且有分格配水和弥散依据时，才考虑二维。</p>

            <div className={css.cols}>
              <div>
                <h3>先分清「去除 90%」的口径</h3>
                <p>进料 100 m³/h、颗粒 200 mg/L、底流 10 m³/h，无反应、无积累：</p>
                <table className={css.table}>
                  <thead><tr><th>口径</th><th>上清</th><th>底流</th></tr></thead>
                  <tbody>
                    <tr><td>质量截留率 90%</td><td className={css.num}>22.22 mg/L</td><td className={css.num}>1,800 mg/L</td></tr>
                    <tr><td>浓度降幅 90%</td><td className={css.num}>20 mg/L</td><td className={css.num}>1,820 mg/L</td></tr>
                  </tbody>
                </table>
                <p className={css.muted}>两种口径不能互换。技能先核对 <code>Qf = Qe + Qu</code>、非负负荷和 <code>Xu ≥ Xf ≥ Xe</code>，无解或不唯一时会说明原因。</p>
              </div>
              <div>
                <h3>节点与连线</h3>
                <ul className={css.list}>
                  <li><b>固定分流</b>：从源池分出上清、底流两条边，按颗粒设浓度倍率 <code>a</code>，溶解态取 <code>a = 1, b = 0</code>。进料 100、底流 10 m³/h、分流 90% 时 <code>ae = 1/9</code>、<code>au = 9</code>；进料改为 150 时需重算。</li>
                  <li><b>三区</b>：F → C → 上清走 Qe，F → B → 底流走 Qu，另建 C → B 颗粒传质边，如 <code>720*Cs</code>。</li>
                  <li><b>一维分层</b>：自顶向下 L1…LN，每层容积 <code>A·H/N</code>，相邻层建 N−1 条向下沉降边。改层数时同步改层容积、连接、进料层和界面参数。</li>
                  <li><b>加反应</b>：任一有容积的槽、区或层可转为 UDM 反应池再绑定模型；固定 ASM1 和标准 BSM1 模板不支持转换。</li>
                </ul>
              </div>
            </div>

            <h3>用一维预跑标定三区</h3>
            <p>多工况比选时，三区比十层省算，但参数要从一维结果标定。下面两个画布是技能随附的配对算例。</p>
            <div className={css.pair}>
              <Live id="prerun" scene="prerun" height={560} compact={480}
                caption="一维四层预跑：每层 100 m³，L2 进料，含合成一级消耗 k = 0.005/h。" />
              <Live id="zones" scene="zones" height={560} compact={480}
                caption="由预跑标定的等效三区：进料区 F、澄清区 C、泥区 B，C → B 为颗粒传质边。" />
            </div>
            <ol className={css.steps}>
              <li><strong>预跑并判稳</strong>沿用同一几何、进料、分流和反应假设，用末段各层浓度、总库存漂移及进出与反应收支判断是否稳定。只看上清会漏掉库存漂移。</li>
              <li><strong>按剖面分区</strong>连续低浓度层归 C，进泥附近归 F，底部泥层归 B。区容取层容积之和，各组分初值取体积加权平均 <code>ΣVi·Xi / ΣVi</code>。</li>
              <li><strong>反算区容与传质</strong>先独立确定进料区容积 VF，再用稳态上清 Xe、底流 Xu 和总库存 M 反算。出现非正区容、K 为负或泥区不闭合时，报告残差，不强行给出参数。
                <pre className={css.formula}>{zoneFormula}</pre>
              </li>
              <li><strong>换工况验证</strong>固定参数，在另一负荷下比较上清、底流、峰值与峰时、库存、反应量和耗时。超出容差时保留一维，或限定三区的用途。</li>
            </ol>
            <aside className={css.note}>
              <strong>配对算例的参考值</strong>
              进料 100 m³/h、3,000 mg/L，底流 40 m³/h。预跑 240 h 末段：上清约 65.81 mg/L，底流约 7,281.23 mg/L，库存约 960.45 kg。
              取进料区 100 m³，得澄清区约 211 m³、泥区约 89 m³、K 约 2,660.65 m³/h。等效泥区容积不能用来推算现场泥床高度。
            </aside>

            <div className={css.cols}>
              <div>
                <h3>二维与计算规模</h3>
                <p>
                  每个保存点的数值量为 <code>节点数 × (组分数 + 1) + 水力边数 + 各传质边通量数</code>，再乘以保存点数，总量上限 2,560,000。
                  3×3 算例每 30 秒保存一次时，跑 14 天需要 3,266,001 个数值，超出上限。二维先用小网格、短时段与一维对照；画布坐标不会生成流场。
                </p>
              </div>
              <div>
                <h3>验收与报告</h3>
                <ul className={css.list}>
                  <li>库存 <code>M = ΣVi·Xi</code>，残差 <code>ΔM − ∫(Qf·Xf − Qe·Xe − Qu·Xu + ΣG)dt</code></li>
                  <li>上清、底流及回流、排泥分项分列，不重复计入</li>
                  <li>报告运行 ID、修订、时间窗、保存点、单位、假设和缺失量</li>
                  <li>拟合与验证用不同工况，区分合成试算与现场验证</li>
                </ul>
              </div>
            </div>

            <div className={css.pair}>
              <div className={css.side}>
                <h3>示例提问</h3>
                <div className={css.prompts}>
                  <Prompt text="二沉池进水 100 m³/h、MLSS 3,000 mg/L，底流 40 m³/h，帮我选沉淀池模型结构并列出缺少的数据，先不要改项目。" />
                  <Prompt text="初沉池 SS 去除 90%，进料 100 m³/h、200 mg/L，底流 10 m³/h。按质量截留率算上清和底流浓度，并给出两条出口边的倍率。" />
                  <Prompt text="把当前一维沉淀池的 L8–L10 转为 UDM 反应池，保持连线和初值，先给我预览。" />
                </div>
              </div>
              <div className={css.side}>
                <h3>随附算例</h3>
                <dl className={css.skills}>
                  {clarifierAssets.map(([file, name, use]) => (
                    <React.Fragment key={file}><dt><a href={skillDir + "assets/" + file}>{name}</a></dt><dd>{use}</dd></React.Fragment>
                  ))}
                </dl>
                <p className={css.muted}>工作台「新建 → 导入副本」可载入这些 JSON。方法与算例说明见<a href={skillDir + "SKILL.md"}>技能正文</a>和<a href={skillDir + "references/RESEARCH.md"}>算例与校核方法</a>。</p>
              </div>
            </div>
          </Section>

          <Section id="tour" title="认识工作台">
            <p>模型页的工艺画布铺满工作区，控件浮在画布四周。将鼠标移到或轻点下方编号，可在画面中定位对应控件。</p>
            <Live id="mixed" scene="mixed" pane="main" height={520} compact={420} callouts={tour}
              caption="在「开始建模」卡选择「用混合槽示例开始」后显示的三节点物料衡算项目。" />
          </Section>

          <Section id="canvas" title="工艺画布">
            <div className={css.cols}>
              <div>
                <h3>编辑</h3>
                <table className={css.table}>
                  <tbody>
                    <tr><td>添加节点</td><td>左上「节点」面板拖入，或点击放到视图中央附近空位</td></tr>
                    <tr><td>连线</td><td>悬停节点四边出现连接点，拖到目标节点；或属性面板「水力连线 →」</td></tr>
                    <tr><td>改名 / 改流量</td><td>双击节点或 <Kbd>F2</Kbd>；双击连线流量</td></tr>
                    <tr><td>多选与分区</td><td><Kbd>⌘</Kbd>/<Kbd>Ctrl</Kbd> 点选或框选，在属性面板新建或并入分区</td></tr>
                    <tr><td>整理流程图</td><td>「新建 → 整理流程图」先预览，确认后保存一份修订</td></tr>
                  </tbody>
                </table>
              </div>
              <div>
                <h3>按键</h3>
                <table className={css.table}>
                  <tbody>
                    <tr><td><Kbd>Enter</Kbd></td><td>保存就地编辑</td></tr>
                    <tr><td><Kbd>Esc</Kbd></td><td>放弃编辑、关闭工艺数据或收起提案卡</td></tr>
                    <tr><td><Kbd>Delete</Kbd></td><td>删除选中节点、连线，或解散聚焦的分区</td></tr>
                    <tr><td><Kbd>↑</Kbd> <Kbd>↓</Kbd> <Kbd>Enter</Kbd></td><td>工艺数据表内同列移动</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
            <h3>修订与计算修订号</h3>
            <p>
              所有修改立即按修订保存。模型另记计算修订号 <code>compute_revision</code>，只在影响计算的内容变化时递增：
              拖动节点、调整端口、平移视口、编辑分区、合成量和界面用词都不改变它，已通过预检的运行审阅仍然有效。
            </p>
            <div className={css.cols}>
              <div>
                <h3>合成量</h3>
                <p>「工艺数据 → 合成量」把组分加权求和，如总氮、总 COD。系数可填数值或模型参数名，系数单位须把组分基准换成合成量基准，例如 X_BH 计入总氮时为 g N/g COD。保存前即时检查换算。</p>
              </div>
              <div>
                <h3>界面用词</h3>
                <p>「工艺数据 → 用词」在「水处理」（进水、排口、回流）与「物料流程」（进料、出料口、循环）间切换，也可逐项改写。只改界面称呼，不参与计算。</p>
              </div>
            </div>
            <h3>水力边浓度变换</h3>
            <p>「工艺数据 → 连线」可逐组分设置 <code>a</code> 与 <code>b</code>，边上浓度为 <code>a × 源池浓度 + b</code>。两支路理想分离时，可按 <code>Q清·a清 + Q浓·a浓 = Q进</code> 选倍率。</p>
          </Section>

          <Section id="agent" title="与 Agent 协作">
            <p>绑定项目后，Agent 用六个建模工具读写当前项目，并沿用会话原有的文件、命令、技能与子 Agent 权限。画布顶部「新建」右侧选择模式：</p>
            <table className={css.table}>
              <thead><tr><th>模式</th><th>Agent 的修改</th><th>要求计算时</th></tr></thead>
              <tbody>
                <tr><td><b>每次确认</b>（默认）</td><td>在右栏确认预览后生效</td><td>预检后请求一次运行批准</td></tr>
                <tr><td><b>自动应用</b></td><td>模型修改和反应池绑定直接生效，归档和恢复需要确认。可撤销最近 20 批普通模型修改</td><td>预检后请求一次运行批准</td></tr>
                <tr><td><b>全自动</b>（含运行）</td><td>当前项目的修改直接生效；涉及其他项目仍需审阅</td><td>预检通过后直接启动</td></tr>
              </tbody>
            </table>
            <p className={css.muted}>「全自动」只能由你在工作台为本会话的当前项目开启，切换项目或重启宿主后恢复为之前的模式。授权状态改变后，旧确认单失效，请重新预检。归档和恢复始终需要确认。</p>

            <div className={css.pair}>
              <Live id="proposal" scene="proposal" height={700} compact={620} resettable
                caption="提案卡：按对象分组列出旧值、新值和单位。点「确认并继续」看画布更新。" />
              <div className={css.side}>
                <h3>一次修改的经过</h3>
                <Chat>
                  <Said>把当前混合槽改名为 A1，增加 A2 和 O 两个 10 m³ 混合槽，流量 100 m³/h，串联后接回原排口；进水 COD 改为 12 mg/L，先给我预览</Said>
                  <Row>
                    <ModelToolRow callId="c2" toolName="aw_update_model" phase="result" sessionId={proposalSession}
                      block={reply({ next_action: "wait_for_user", preview: { name: "流程修改" } }, "preview")} />
                  </Row>
                </Chat>
                <ol className={css.steps}>
                  <li><strong>预览</strong>提案浮在画布顶部；新增为虚线，改动标橙色，删除或改接前的旧路线变淡。点行可定位对象，<Kbd>Esc</Kbd> 或「−」收起。</li>
                  <li><strong>决定</strong>
                    <span className={css.decisions}>
                      <span><b>确认并继续</b>保存修订，助手在原会话继续下一步</span>
                      <span><b>仅应用</b>只保存本批</span>
                      <span><b>拒绝</b>放弃本批</span>
                    </span>
                  </li>
                  <li><strong>冲突与过期</strong>先发生人工编辑时卡片标为「修订冲突」，需在新修订上重新预览；提案等待 10 分钟或宿主重启后失效。</li>
                </ol>
              </div>
            </div>
          </Section>

          <Section id="prompts" title="示例提问">
            <div className={css.pair}>
              <GuideSpecimen />
              <div className={css.side}>
                <h3>常用说法</h3>
                <div className={css.prompts}>
                  <Prompt text="用内置的 UDM开环BSM1项目创建一个副本，先给我看预览。" />
                  <Prompt text="把当前项目的进水 COD 从 10 改为 12 mg/L，先给我预览" />
                  <Prompt text="A 以一级速率等质量转成 B，速率常数 k 取 0.05/h，请填入反应模型" />
                  <Prompt text="把当前项目的进水 COD 改为 12 mg/L，运行并告诉我 4 小时的出水 COD" />
                  <Prompt text="比较这两次运行，4 小时出水 COD 的 B−A 是多少？给我原始点编号" />
                  <Prompt text="用沉淀池建模技能，说明如何从一维预跑结果标定三区。先列出需要的分层浓度和库存数据。" />
                </div>
                <p className={css.muted}>第四条在「全自动」模式下可以连续执行。在「每次确认」模式下，你会依次看到修改预览和运行确认。</p>
              </div>
            </div>
          </Section>

          <Section id="udm" title="UDM 反应模型">
            <div className={css.pair}>
              <Live id="udm" scene="udm" height={620} compact={480} caption="导入的 UDM 单池练习项目。组分为 A 和 B，反应池待绑定。" />
              <div className={css.side}>
                <ol className={css.steps}>
                  <li><strong>选中反应池</strong>运行条提示「请先绑定反应模型」，点「核对 UDM 配置」打开该池的模型。</li>
                  <li><strong>编写或核对</strong>组分、参数、Petersen 计量矩阵和速率公式；可让 Agent 写入草稿，草稿不会直接生效。</li>
                  <li><strong>校验并审阅</strong>检查量纲与守恒，分别显示相对生效模型和 Agent 建议的差异。</li>
                  <li><strong>确认应用到反应池</strong>保存为新版本并绑定；「预检运行」旁显示绑定的 UDM 版本。</li>
                </ol>
                <h3>多池与参数覆盖</h3>
                <p>单份定义最多包含 128 个组分、128 个过程和 256 个参数，v2 另支持 128 个中间量。草稿上限为 256 KiB。公式编辑器显示当前过程的速率单位，能识别 where、比较和幂运算，并提示缺少运算符或参数数量错误。</p>
                <p>水温可用 °C 或 K，水龄用 h。两者按流量混合，水龄还会随时间增长。请逐池填写初值。库存、负荷和桑基图只计物料。</p>
                <p>多个反应池可共用同一模型并逐池覆盖参数；「批量覆盖同版本参数」一次改多池。「运行设置 → 本次运行的反应池绑定」逐池查看，草稿有问题时可「恢复 v… 绑定版草稿」。</p>
                <h3>项目计量</h3>
                <p>可登记自定义计量种类、单位和带来源的换算倍率，以总量或每体积单位建模；库存、负荷与反应报表使用运行冻结的定义。</p>
              </div>
            </div>
          </Section>

          <Section id="run" title="预检与运行">
            <h3>多段续算</h3>
            <p>让助手按原进水表切片，相邻两段共用一个端点。在运行记录中选父保存点，点「检查衔接」。工艺相同可用「严格续算」。工艺变化后选择「仅继承初值」，核对沿用的节点和组分，再预检新工况。</p>
            <h3>独立工况批量试算</h3>
            <p>例如向助手提出「用当前混合槽分别试算进水 COD 为 150、200、250 mg/L 的三行工况，按出水均值汇总」。助手用 <code>aw_batch</code> 提交工况表，最多 64 行、32 列。每行从同一个冻结基准开始，整批预检和确认后逐行运行。可在运行栏查看进度和停止整批，按批次编号补算指定行。试算保留正式模型的原值。</p>
            <ol className={css.steps}>
              <li><strong>预检运行</strong>冻结当前修订的计算输入，生成确认单「项目 · 时长」：起点、进水、计算、工艺和评价；校验信息里有输入摘要与环境版本。</li>
              <li><strong>确认运行</strong>开始求解。运行记录胶囊显示已用时间和占超时上限的比例，「停止」可中止。</li>
              <li><strong>查看结果</strong>完成后进入「结果」画布。运行记录列出每次运行所基于的修订，可核验状态，或复制运行 ID 与结果文件路径。</li>
              <li><strong>检查积分</strong>打开「运行记录」展开稀疏 BDF 各轮容差、耗时、求值次数与误差。越界候选会丢弃，只有连续两轮有效且达到请求精度才接受。旧记录缺少的数据标为「未记录」。</li>
              <li><strong>定位异常</strong>检查保存点、时间、节点、组分、单位及越界判据。只调整布局后仍能定位，修改计算输入后请重新预检并运行。</li>
            </ol>
            <table className={css.table}>
              <thead><tr><th>限制</th><th>数值</th></tr></thead>
              <tbody>
                <tr><td>单次计算的图规模</td><td className={css.num}>128 个节点 · 256 条边（水力边与传质边合计）</td></tr>
                <tr><td>单次运行保存的数值</td><td className={css.num}>2,560,000</td></tr>
                <tr><td>保存点数</td><td className={css.num}>时长 (h) × 每小时步数 + 1（含初始点）</td></tr>
                <tr><td>项目快照 / 计算输入</td><td className={css.num}>各 8 MiB</td></tr>
                <tr><td>运行超时</td><td className={css.num}>1–600 秒</td></tr>
              </tbody>
            </table>
            <p>超限时仍可编辑模型，降低每小时步数或缩短时长后重新预检；快照或计算输入超过 8 MiB 时，减少进水等时序数据。例如每点 106 个数值、保存 5,041 点时共 534,346 个数值，可以通过。</p>
            <div className={css.cols}>
              <div>
                <h3>运行设置</h3>
                <p>Lite 使用 NumPy/SciPy 引擎。可调整积分方法、相对容差、时长和步数，改动后保存为新修订。最下方「运行氛围灯」保存在本机浏览器。</p>
              </div>
              <div>
                <h3>命名工况</h3>
                <p>在确认单或历史运行中「保存命名工况」，之后在「运行设置 → 命名工况」选择并「预检这个工况」复算；可选「对比基准」核对方程、参数和来源。</p>
              </div>
            </div>
            <p>空白项目预检会按节点列出缺失组分。点「填写初值」，在需要的组分下输入数值，再「预览填入缺项」；零也是有效输入。</p>
          </Section>

          <Section id="results" title="结果与对照">
            <ul className={css.list}>
              <li><b>六组同屏</b>：基准 A 与最多五组对照 B–F，节点色条标出各组位置，卡片逐组给出读数。</li>
              <li><b>结果卡片</b>：线性 / 对数曲线（近乎恒定的序列画成平线）、质量账、按 UDM 过程分项的物料去向、全流程桑基图（可按分区成图、叠加或并排对照、切换表格并导出 SVG/PNG）。</li>
              <li><b>热力图</b>：节点 × 时间、组分 × 节点，可切到对照组或看差值。</li>
              <li><b>时间窗统计</b>　只选一组运行，选择节点、排口或水力边，设置起止时刻和阈值，点「计算统计」。节点均值按时间加权，排口和水力边按流量加权。P95 取窗口内原始保存点的第 95 百分位。超限按严格大于阈值计时和计次。</li>
              <li><b>运行历史</b>　运行记录以及 A–F 菜单按每页 20 条加载更早记录。对照菜单只统计成功的运行。</li>
              <li><b>原始证据</b>：每个读数可展开到原始保存点；选定时间窗后就地校验，点「全部时间」回到全程。</li>
              <li><b>对话追溯</b>：<code>aw_read_result</code> 回执的「查看原始数据」回到对应运行和原始行。</li>
            </ul>
          </Section>

          <Section id="projects" title="项目与恢复">
            <div className={css.cols}>
              <div>
                <h3>「新建」菜单</h3>
                <ul className={css.list}>
                  <li>「空白 UDM 项目」从头搭建；「示例」先预览再新建，见<a href="#examples">示例项目</a>。</li>
                  <li>转为 UDM 副本：单池三节点物料衡算项目另建一份 UDM 项目，混合槽换成 UDM 反应池</li>
                  <li>「导出项目」下载模型 JSON。「导入副本」支持 <code>aw_project.v1</code>、<code>canvas_graph.v1</code> 与部分旧版导出，上限 4 MiB。</li>
                  <li>「完整备份（ZIP）」保存当前项目的模型、修订、布局、UDM 绑定、已存草稿、命名工况、冻结输入和已核验的历史结果。请先保存编辑，等待运行结束。</li>
                  <li>重命名、复制、归档、恢复当前项目或其他项目</li>
                </ul>
              </div>
              <div>
                <h3>从备份恢复副本</h3>
                <p>在目标工作台选「新建 → 从备份恢复副本」，选择可信的 ZIP 或备份 JSON。也可以在当前消息中明确给出本机绝对路径，请助手发起预览。</p>
                <p>核对来源、项目 ID、修订和各类记录数，由宿主所有者点「确认恢复副本」。系统复核文件后创建新项目并切换，原项目保留。同名项目可按 ID 末六位区分。拒绝后当前项目不变。</p>
                <p>恢复后可直接查看运行记录和历史曲线。请重新核对、保存并校验草稿。继续运行前需要预检，恢复不会启动计算。</p>
              </div>
            </div>
            <div className={css.cols}>
              <div>
                <h3>备份范围</h3>
                <p>每份备份限一个开环项目，文件与解包总量各限 256 MiB，最多 4,096 个条目。排除会话凭据、恢复码、授权、写锁、日志和失败任务的未核验结果。</p>
                <p>备份包含未加密的模型和运行数据。SHA-256 用于检查内容完整性。仅部分无 Lite 清单的纯开环备份兼容。</p>
              </div>
              <div>
                <h3>恢复项目.json</h3>
                <p>保存在工作区目录，内含原会话重新连接用的恢复码。切换设备、重装或凭据失效时，用 <code>/绑定项目</code> 选择它重新连接原工作区。每次恢复后会换新，请用最新的一份。</p>
                <p className={css.warn}>分享工作区前先移除「恢复项目.json」。</p>
              </div>
            </div>
          </Section>

          <Section id="faq" title="常见问题">
            <dl className={css.faq}>
              <dt>提示 <code>HOST_BUILD_MISMATCH</code></dt>
              <dd>升级后宿主和页面版本不一致。完全退出 DSH，再打开原会话。</dd>
              <dt>提案卡显示「修订冲突」</dt>
              <dd>提案生成后项目又被手动修改。让 Agent 在新修订上重新预览，或点卡片上的「重新预览」。</dd>
              <dt>「全自动」自己关掉了</dt>
              <dd>切换项目或宿主重启后会恢复为「每次确认」或「自动应用」，需要时重新开启。</dd>
              <dt>预检提示数值总量超限</dt>
              <dd>降低每小时步数或缩短时长；总量 = 保存点数 × 每点记录的数值个数，上限 2,560,000。</dd>
              <dt>预检提示超过 8 MiB</dt>
              <dd>项目快照或计算输入过大，通常来自很长的进水时序。减少时序数据后重新预检。</dd>
              <dt>工作区在移动硬盘上</dt>
              <dd>重开原会话前，把硬盘挂载到原来的位置。展开「计算环境」可看到完整路径。</dd>
              <dt>宿主不支持文件夹选择器</dt>
              <dd>开始建模卡会提示，一键改用默认位置即可。</dd>
              <dt>DSH 提示插件版本不兼容</dt>
              <dd>核对已安装的 Lite 版本和 DSH 版本。Lite {BUILD} 的安装范围为 <code>{engines.dsh}</code>。旧版 DSH 的安装命令见<a href="#install">「安装与计算环境」</a>末尾。</dd>
            </dl>
          </Section>

          <footer className={css.footer}>
            <span>AutoWaterSimu Lite {BUILD} · 兼容 DSH {engines.dsh}</span>
            <span>页内工作台由插件源码渲染，示例状态由宿主代码生成。主题来自 <code>@deepseek-ai/dsh-client-ui-theme</code> 0.4.0-rc.1（MIT）。<a href={repo}>GitHub 仓库</a></span>
          </footer>
        </main>
      </div>
    </div>
  );
}
