// Workbench states for the HTML manual, produced by the plugin's own host code.
// Each scene is what the host answers to the workbench's `read`, and, where the manual lets the
// reader press a button, to the request that button sends. The manual therefore renders the real
// client against real project documents instead of hand-drawn copies.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Projects, digest, writeJson } from "../../host/projects.js";
import { BUILD } from "../../shared/version.js";

// 助手提交的拓扑预览：改名 A1，新增 A2、O 并串联，进水 COD 10 → 12 mg/L（README 中的示例提问）。
const SERIES = [
  { kind: "rename_node", id: "n_tank", label: "A1" },
  { kind: "add_node", id: "n_a2", type: "tank", label: "A2", volume: 10, x: 480, y: 0 },
  { kind: "add_node", id: "n_o", type: "tank", label: "O", volume: 10, x: 720, y: 0 },
  { kind: "move_node", id: "n_out", x: 960, y: 0 },
  { kind: "reconnect_edge", id: "e_tank_out", source: "n_o", target: "n_out" },
  { kind: "add_edge", id: "e_a1_a2", source: "n_tank", target: "n_a2", flow_rate: 100 },
  { kind: "add_edge", id: "e_a2_o", source: "n_a2", target: "n_o", flow_rate: 100 },
];
const COD = { object_type: "node", object_id: "n_in", field: "concentration", component: "COD", old_value: 10, value: 12, unit: "mg/L" };

export function recordScenes() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aw-manual-"));
  try {
    const workspace = (session) => {
      const root = path.join(tmp, session);
      fs.mkdirSync(root, { recursive: true });
      const projects = new Projects(root);
      projects.engines = ["numpy"];
      writeJson(projects.registry, []);
      return { projects, entry: projects.createWorkspace(session, digest(session)) };
    };
    // Paths the reader sees name a neutral location, not this machine's temporary folder.
    const state = ({ projects, entry }) => structuredClone({
      build: BUILD, ...projects.state(entry),
      workspace_directory: "~/.dsh/autowatersimu-lite/projects/" + entry.projectId,
    });
    const base = ({ projects, entry }) => {
      const model = projects.read(entry);
      return { project_id: model.project_id, expected_revision: model.revision, expected_generation: projects.catalog(entry).generation };
    };
    const create = (ws, template_id) => {
      const p = ws.projects.previewProject(ws.entry, { ...base(ws), action: "create", template_id });
      ws.projects.decide(ws.entry, p.proposal_id, "approve", p.digest);
      return ws;
    };
    const proposal = (session) => {
      const ws = workspace(session);
      const p = ws.projects.preview(ws.entry, { ...base(ws), topology: SERIES, changes: [COD] }, "chat");
      return { ws, p, pending: state(ws) };
    };

    const approved = proposal("approve");
    approved.ws.projects.decide(approved.ws.entry, approved.p.proposal_id, "approve", approved.p.digest);
    const rejected = proposal("reject");
    rejected.ws.projects.decide(rejected.ws.entry, rejected.p.proposal_id, "reject", rejected.p.digest);
    const after = { approve: state(approved.ws), reject: state(rejected.ws) };
    // 「新建 → 示例 → 二维沉淀池」的预览卡：确认新建并切换，或拒绝后留在原项目。
    const example = (session) => {
      const ws = workspace(session);
      const p = ws.projects.previewProject(ws.entry, { ...base(ws), action: "create", template_id: "clarifier_3x3" });
      return { ws, p, pending: state(ws) };
    };
    const exampleYes = example("example-approve");
    exampleYes.ws.projects.decide(exampleYes.ws.entry, exampleYes.p.proposal_id, "approve", exampleYes.p.digest);
    const exampleNo = example("example-reject");
    exampleNo.ws.projects.decide(exampleNo.ws.entry, exampleNo.p.proposal_id, "reject", exampleNo.p.digest);
    // 沉淀池建模技能附带的合成算例，按工作台「导入副本」的方式载入。
    const asset = (session, file) => {
      const ws = workspace(session);
      const model = ws.projects.read(ws.entry);
      const url = new URL("../../skills/aw-clarifier-setup/assets/" + file, import.meta.url);
      ws.projects.import(ws.entry, { model_id: model.project_id, expected_revision: model.revision, document: JSON.parse(fs.readFileSync(url, "utf8")) });
      return ws;
    };
    const single = workspace("udm");
    const initial = single.projects.read(single.entry);
    single.projects.import(single.entry, {
      model_id: initial.project_id, expected_revision: initial.revision,
      document: JSON.parse(fs.readFileSync(new URL("../../shared/udm-example.json", import.meta.url), "utf8")),
    });

    return {
      // 三节点物料衡算：/开始建模 后的默认项目。
      mixed: { read: state(workspace("mixed")) },
      // The same editable UDM example that the Lite workbench offers under 新建.
      bsm1: { read: state(create(workspace("bsm1"), "udm_bsm1_example")) },
      layers: { read: state(create(workspace("layers"), "clarifier_1d")) },
      example: { read: exampleYes.pending, decide: { approve: state(exampleYes.ws), reject: state(exampleNo.ws) } },
      prerun: { read: state(asset("prerun", "clarifier-layers.json")) },
      zones: { read: state(asset("zones", "clarifier-zones.json")) },
      // 等待确认的流程修改；三个按钮各对应宿主的一次决定。
      proposal: { read: approved.pending, decide: { approve: after.approve, approve_and_continue: after.approve, reject: after.reject } },
      // UDM 单池：自定义反应单元，尚未绑定反应模型。
      udm: { read: state(single) },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
