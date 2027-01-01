import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, IconLayersOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ResultCard } from "./ResultPanel";
import ModelToolCard, { type ModelToolCardProps } from "./ModelToolCard";
import ModelHome from "./ModelHome";
import { createWorkbenchOpener, type WorkbenchParams } from "./openWorkbench";
import ResultView from "./ResultView";
import { parseDocumentText } from "../shared/document.js";
import { BUILD, API } from "../shared/version.js";
import { startCommand, bindCommand } from "../shared/workspace-commands.js";
import WorkspaceCommandReceipt, { type WorkspaceCommandOutcome } from "./WorkspaceCommandReceipt";
import "./panel.css";
import "./SelectMenu.module.css";
import type { RunControlsHandle } from "./RunPanel";
import mainPanel from "./MainPanel.module.css";
import Workbench from "./Workbench";
import { WordsProvider } from "./vocabulary";
import { nodeKindLabels, wordsOf } from "../shared/vocabulary.js";
import WorkspaceNav from "./WorkspaceNav";
import StartCard, { StartFailure, StartLoading } from "./StartCard";
import { call, enterWorkspace, located, type FaultContext, type HostError, desktopGrant, draftSignature, editorsOf, keyFor, readReply, unbound, workspacePath, type WorkspaceStamp } from "./api";
import { useWorkspaceGrant, writeWorkspaceGrant } from "./workspaceGrant";

type Citation = {run_id:string; model_id:string; metric?:string; object_id?:string; component?:string};
function canvasViewport(panel: HTMLElement | null) {
  const canvas = panel?.querySelector<HTMLElement>(".aw-canvas .react-flow");
  if (canvas?.checkVisibility() && canvas.clientWidth && canvas.clientHeight)
    return { width: canvas.clientWidth, height: canvas.clientHeight };
}
function Panel({ session, navigation, startExtra }: {
  session: string; navigation?: {revision: number; params?: {aw_entry?: string; aw_batch?: string; aw_point?: Citation}};
  /** Shown on the 开始建模 card below its own actions. */
  startExtra?: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const displayed = useRef<{project_id:string; revision:number; generation:number; surface:string; view:string} | null>(null);
  // A UDM reactor to open on the model canvas once the project it belongs to is shown.
  const [pendingUdm, setPendingUdm] = useState<{ id?: string } | null>(null);
  const runControls = useRef<RunControlsHandle | null>(null);
  const [requestedNode, setRequestedNode] = useState<{ id: string; project: string; type?: "node" | "edge" } | null>(null);
  const [view, setView] = useState("model"),
    [guideOpen, setGuideOpen] = useState(false),
    [citation, setCitation] = useState<Citation | null>(null);
  const [handledEntry, setHandledEntry] = useState<number | null>(null);
  const requested = navigation?.params?.aw_entry;
  const entry = navigation?.revision !== handledEntry && (requested === "start" || requested === "bind") ? requested : null;
  function finishEntry() {
    setHandledEntry(navigation?.revision ?? null);
    setCitation(null);
    setView("model");
  }
  useEffect(() => {
    const ref = navigation?.params?.aw_point;
    if (ref) {
      setCitation(ref);
      setView("result");
    }
  }, [navigation?.revision]);
  const grant = useWorkspaceGrant(session);
  const [state, setState] = useState(null),
    [message, setMessage] = useState(""),
    // The code and place of the fault behind the current message, when the host gave them.
    [fault, setFault] = useState<{ text: string; code?: string; context?: FaultContext; retry?: () => void; retryLabel?: string } | null>(null),
    [pending, setPending] = useState(false);
  const fullAutoNotice = "全自动已在当前会话的此项目开启，切换项目或重启后失效。";
  const layoutNotice = message.startsWith("保留当前布局");
  const isTransientMessage = layoutNotice || [fullAutoNotice, "已保存", "已通知助手继续"].includes(message);
  useEffect(() => {
    if (!isTransientMessage) return;
    const t = setTimeout(() => setMessage((cur) => (cur === message ? "" : cur)), layoutNotice ? 6500 : 2500);
    return () => clearTimeout(t);
  }, [message, isTransientMessage, layoutNotice]);
  const latest = useRef<WorkspaceStamp | null>(null),
    requestId = useRef(0),
    applied = useRef(0),
    busy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    const rendered = state as WorkspaceStamp | null;
    const surface = panel.current?.closest("[data-sidebar-right-session]") ? "sidebar" : "main";
    displayed.current = rendered && !entry ? { project_id: rendered.model.project_id, revision: rendered.model.revision,
      generation: rendered.catalog.generation, surface, view } : null;
  }, [state, view, entry]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  function accept(data, seq) {
    if (!live.current || seq < applied.current) return;
    const prev = latest.current;
    const previousEditors = editorsOf(prev);
    if (prev && (data.catalog.generation < prev.catalog.generation ||
        (data.catalog.generation === prev.catalog.generation && (
          data.model.revision < prev.model.revision ||
          (data.model.revision === prev.model.revision && editorsOf(data).some(e =>
            (e.draft?.revision ?? 0) < (previousEditors.find(old => old.node_id === e.node_id)?.draft?.revision ?? 0))))))) return;
    const changed = editorsOf(data).find(e => e.draft?.author === "agent" &&
      previousEditors.find(old => old.node_id === e.node_id)?.draft?.revision !== e.draft.revision);
    applied.current = seq;
    if (
      prev &&
      prev.catalog.generation === data.catalog.generation &&
      prev.model.revision === data.model.revision &&
      prev.review?.proposal_id === data.review?.proposal_id &&
      draftSignature(prev) === draftSignature(data) &&
      prev.review?.status === data.review?.status &&
      prev.review?.undoable === data.review?.undoable &&
      prev.authorization_revision === data.authorization_revision &&
      prev.apply_mode === data.apply_mode
    )
      return;
    if (
      changed &&
      !navigation?.params?.aw_point &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
    ) {
      setRequestedNode({ id: changed.node_id, project: data.model.project_id });
      setView("model");
    }
    if ((prev && prev.catalog.generation !== data.catalog.generation) ||
        // A new proposal waits on the model canvas, whichever view was open.
        (data.review?.status === "pending" && data.review.proposal_id !== prev?.review?.proposal_id)) {
      setCitation(null);
      setView("model");
    }
    latest.current = data;
    setState(data);
  }
  async function request(op: string, body = {}, signal?: AbortSignal) {
    const seq = ++requestId.current;
    if (op !== "read") applied.current = seq;
    const result = await call(op, session, grant, body, signal);
    if (!signal?.aborted && op !== "backup-download") accept(result, seq);
    return result;
  }
  useEffect(() => {
    applied.current = ++requestId.current;
    latest.current = null;
    setState(null);
    if (!grant) return;
    const controller = new AbortController();
    let running = false;
    let lastRead = 0;
    const stop = () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
    const refresh = async () => {
      if (running || busy.current || document.hidden) return;
      if (lastRead && !panel.current?.checkVisibility() && Date.now() - lastRead < 6000) return;
      lastRead = Date.now();
      running = true;
      try {
        const stamp = panel.current?.checkVisibility() && displayed.current;
        await request("read", stamp ? { displayed: { ...stamp,
          viewport: stamp.view === "model" ? canvasViewport(panel.current) : undefined } } : {}, controller.signal);
      } catch (e) {
        if (controller.signal.aborted) return;
        const text = e instanceof Error ? e.message : String(e);
        setMessage(text);
        // A refused credential stays refused; reopening with a recovery file replaces the grant.
        if (text.includes("PROJECT_ACCESS_DENIED")) stop();
      } finally {
        running = false;
      }
    };
    const timer = setInterval(refresh, 650);
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      stop();
    };
  }, [session, grant]);
  async function act(op: string, body: Record<string, unknown>, signal?: AbortSignal) {
    if (busy.current) {
      setMessage("上次更改正在保存，请稍后重试");
      return;
    }
    busy.current = true;
    setPending(true);
    const arranging = op === "edit-preview" && Array.isArray(body.topology) && body.topology.length === 1 && body.topology[0].kind === "arrange_layout";
    if (arranging) setMessage("正在整理流程图…");
    if (op === "backup-download") setMessage("正在核验历史结果并打包…");
    if (op === "backup-preview") setMessage("正在核验备份…");
    if (op === "backup-confirm") setMessage("正在复核文件并恢复副本…");
    try {
      const kind = (body.operation as {kind?:string} | undefined)?.kind;
      const layoutEdit = op === "edit-preview" || (op === "edit" && (kind === "connect" || kind === "reconnect"));
      const result = await request(op, layoutEdit ? { ...body, viewport: canvasViewport(panel.current) } : body, signal);
      if (signal?.aborted) return;
      // A decided proposal reports itself on its card; the canvas shows a switched project.
      if (op === "backup-download") {
        const url = URL.createObjectURL(result);
        const link = document.createElement("a");
        link.href = url;
        link.download = "AutoWaterSimu-Lite-" + body.model_id + "-r" + body.expected_revision + ".zip";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        setMessage("已生成完整备份，包含保存的草稿、工况和已核验结果");
      } else if (op === "backup-confirm") setMessage("已恢复并切换到新副本，未启动计算");
      else if (arranging || op === "backup-preview" || op === "udm-override-preview" || op === "project-preview") setMessage("");
      else if (op === "enable-full-auto") setMessage(fullAutoNotice);
      else setMessage(op === "decide" ? (result.continuation === "queued" ? "已通知助手继续" : "") : "已保存");
      return true;
    } catch (e) {
      if (signal?.aborted) { setMessage("已取消校验，已保存的草稿保留"); return; }
      const err = e as HostError;
      if (arranging && err.code === "NO_CHANGES") {
        setFault(null);
        setMessage(err.detail || "保留当前布局。试排没有产生位置或端口变化。");
        return true;
      }
      setMessage(err.message);
      setFault({ text: err.message, code: err.code, context: err.context,
        retryLabel: arranging ? "重试整理" : "重试继续",
        retry: arranging || err.code === "CONTINUATION_FAILED" ? () => { void act(op, body); } : undefined });
      try {
        await request("read");
      } catch (_refreshError) {
        // Preserve the failed edit's message when the follow-up read also fails.
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const storage = desktopGrant() ? localStorage : sessionStorage;
  const pendingKey = keyFor(session) + ":pending";
  async function digest(cap: string) {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cap)));
    return Array.from(bytes, (v) => v.toString(16).padStart(2, "0")).join("");
  }
  const randomCap = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, "0")).join("");
  // Creates this session's workspace from the sample or an imported model. A retry after an
  // interrupted attempt reuses the page credential that the host may already have recorded.
  async function createWorkspace(pick: boolean, file?: { name: string; text: string }, blank = false) {
    let document = null;
    if (file)
      try {
        document = parseDocumentText(file.text);
      } catch (e) {
        if (e instanceof SyntaxError) throw new StartFailure(file.name + " 不是有效的 JSON 文件。");
        const fault = e as { message?: string; code?: string };
        throw new StartFailure(fault.message ?? String(e), fault.code);
      }
    const current = latest.current;
    if (grant && current) {
      const base = { model_id: current.model.project_id, expected_revision: current.model.revision, expected_generation: current.catalog.generation };
      const ok = document ? await act("import", { ...base, document })
        : await act("project-preview", { ...base, template_id: blank ? "udm_blank" : "mixed_tank" });
      if (!ok) throw new StartFailure("无法打开所选项目，请查看工作台提示后重试。");
      finishEntry();
      return;
    }
    const cap = storage.getItem(pendingKey) || randomCap();
    storage.setItem(pendingKey, cap);
    let reply;
    try {
      reply = await enterWorkspace("workspace-start", session, { capability_hash: await digest(cap), pick, blank });
    } catch (e) {
      const code = (e as HostError).code;
      if (code === "PROJECT_ACCESS_DENIED") throw new StartFailure("", code, "bound");
      if (code === "PICKER_UNAVAILABLE") throw new StartFailure("此宿主不能打开系统文件夹选择器。", code, "picker");
      const known: Record<string, string> = {
        INVALID_LOCATION: "所选文件夹不可用，请重新选择。",
        LOCATION_UNWRITABLE: "无法在所选位置保存工作区，请选择可写的文件夹。",
      };
      throw new StartFailure(known[code ?? ""] ?? "无法创建工作区，请重试。", code);
    }
    if (reply.cancelled) throw new StartFailure("", undefined, "cancelled");
    const next = { project: reply.project_id ?? "", cap };
    if (!/^w_[a-f0-9-]{36}$/.test(next.project)) throw new StartFailure("未收到工作区 ID，请重试。");
    writeWorkspaceGrant(session, next);
    storage.removeItem(pendingKey);
    setMessage("");
    if (document)
      try {
        const v = await call("read", session, next);
        await call("import", session, next, {
          model_id: v.model.project_id,
          expected_revision: v.model.revision,
          expected_generation: v.catalog.generation,
          document,
        });
      } catch (e) {
        setMessage(e instanceof Error ? e.message : String(e));
      }
    finishEntry();
  }
  // Reopens a project with its recovery or pairing code. The page keeps its old credential
  // until the host accepts the new one.
  async function openProject(project: string, ticket: string) {
    if (/\s/.test(project) || /\s/.test(ticket)) throw new StartFailure("项目 ID 或配对码格式不对。", "INVALID_BIND");
    const cap = randomCap();
    let reply;
    try {
      reply = await enterWorkspace("workspace-bind", session, { project_id: project, ticket, capability_hash: await digest(cap) });
    } catch (e) {
      const code = (e as HostError).code;
      const known: Record<string, string> = {
        PROJECT_ACCESS_DENIED: "项目与配对码不匹配。恢复文件只能在创建项目的会话中使用，每次恢复后会换新，请用最新的一份。",
        INVALID_BIND: "项目 ID 或配对码格式不对。",
        PROFILE_TOOLSET_MISMATCH: "当前 DSH 配置的工具集与插件不一致，无法打开。",
      };
      throw new StartFailure(known[code ?? ""] ?? "项目暂时无法打开，请重试。", code);
    }
    if (reply.cancelled) throw new StartFailure("", undefined, "cancelled");
    writeWorkspaceGrant(session, { project, cap });
    setMessage("");
    finishEntry();
  }
  async function selectBoundProject(id: string) {
    const current = latest.current;
    if (!current) throw new StartFailure("项目仍在读取，请稍后重试。");
    if (id !== current.model.project_id && !await act("select", {
      model_id: current.model.project_id, expected_revision: current.model.revision,
      expected_generation: current.catalog.generation, target_id: id,
    })) throw new StartFailure("无法切换项目，请重新选择。");
    finishEntry();
  }
  const model = state?.model;
  const openedBatch = useRef<number | undefined>(undefined);
  useEffect(() => {
    const id = navigation?.params?.aw_batch;
    if (id && model && runControls.current && openedBatch.current !== navigation?.revision) {
      openedBatch.current = navigation?.revision;
      setView("model");
      runControls.current.batch(id);
    }
  }, [navigation?.revision, model]);
  const vocabularyKey = JSON.stringify([model?.editor.metadata?.template_source, model?.editor.ui_state?.vocabulary]);
  // The words change only with the project's template and vocabulary, not with every revision.
  const vocabulary = useMemo(() => {
    const words = wordsOf(model?.editor);
    return { words, kinds: nodeKindLabels(model?.editor, words) };
  }, [vocabularyKey]);
  const denied = message.includes("PROJECT_ACCESS_DENIED");
  const showStart = !grant || (!model && denied) || (entry && model);
  const navTabs = model
    ? [
        { key: "model", label: "模型", active: view === "model" },
        { key: "result", label: "结果", active: view === "result" },
      ]
    : [];
  const selectView = (key: string) => {
    setCitation(null);
    setView(key);
  };
  function openUdm(id?: string) {
    setCitation(null);
    setPendingUdm({ id });
    setView("model");
  }
  useEffect(() => {
    const shown = state as (WorkspaceStamp & { model: { udm_workspace?: { bindings?: Record<string, unknown> } } }) | null;
    if (!pendingUdm || !shown?.model) return;
    const id = pendingUdm.id ?? unbound(shown, shown.model.udm_workspace?.bindings) ?? editorsOf(shown)[0]?.node_id;
    if (id) setRequestedNode({ id, project: shown.model.project_id });
    setPendingUdm(null);
  }, [pendingUdm, state]);
  function openPreflight() {
    setView("model");
    runControls.current?.prepare();
  }
  return (
      <section
        ref={panel}
        className="aw-workspace"
        data-view={showStart ? "start" : view}
        data-build={BUILD}
        aria-label="水处理建模"
      >
        {showStart && (
          <StartCard key={entry ? entry + navigation?.revision : grant ? "denied" : "start"}
            entry={entry} denied={grant && !model && denied ? grant.project : null}
            projects={(state as WorkspaceStamp | null)?.catalog.items}
            select={selectBoundProject} back={model ? finishEntry : undefined}
            create={createWorkspace} open={openProject} extra={startExtra} />
        )}
        {grant && !model && !denied && <StartLoading />}
        {grant && model && (
          <WordsProvider value={vocabulary}>
            <div className="aw-model-view" hidden={!!entry || view !== "model"}>
              <Workbench
                topRight={
                  view === "model" ? (
                    <WorkspaceNav
                      floating
                      tabs={navTabs}
                      onSelect={selectView}
                      modelName={model.editor.name}
                      revision={model.revision}
                    />
                  ) : null
                }
                onOpenGuide={() => setGuideOpen(true)}
                guide={
                  guideOpen
                    ? {
                        recovery: grant.project.startsWith("w_") ? (workspacePath(state) || grant.project) + "/恢复项目.json" : null,
                        onClose: () => setGuideOpen(false),
                      }
                    : null
                }
                requestedNode={requestedNode}
                runControls={runControls}
                openUdm={openUdm}
                key={model.project_id}
                onResult={(id) => {
                  setCitation({
                    run_id: id,
                    model_id: model.project_id,
                    ...(model.model_family === "bsm1_open_steady" ? {object_id:"effluent", component:"S_NH"} : {}),
                    ...(model.editor.graph_id === "pg_asm1_takacs_recycle" &&
                      model.editor.nodes.some((n:{id:string;type:string}) => n.id === "effluent" && n.type === "output")
                      ? {object_id:"effluent"} : {}),
                    metric: model.editor.nodes.some((n: {type:string}) => n.type === "output") ? "effluent" : "node",
                  });
                  setView("result");
                }}
                state={state}
                act={act}
                pending={pending}
                report={setMessage}
                runRequest={async (op, body, signal) =>
                  (await call(op, session, grant, body, signal)).value
                }
                setup={{
                  workspaceDirectory: workspacePath(state),
                  visible: () => panel.current?.checkVisibility() ?? false,
                  request: async (op: string, body: Record<string, never>, signal?: AbortSignal) =>
                    (await call(op, session, grant, body, signal)).value,
                  upload: async (file: File) => {
                    const r = await fetch(API + "/setup-upload", {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/zip",
                        "X-AW-Session": session,
                        "X-AW-Project": grant.project,
                        "X-AW-Capability": grant.cap,
                      },
                      body: file,
                    });
                    const v = await readReply(r);
                    if (!r.ok) throw Error(v.error);
                    return v.value;
                  },
                }}
              />
            </div>
            {!entry && view === "result" && (
              <ResultView
                key={JSON.stringify([model.project_id, citation, navigation?.revision])}
                model={model}
                citation={citation}
                nav={<WorkspaceNav floating tabs={navTabs} onSelect={selectView} modelName={model.editor.name} revision={model.revision} />}
                emptyAction={
                  model.model_family === "udm" && unbound(state, model.udm_workspace?.bindings)
                    ? { label: "核对 UDM 配置", open: () => openUdm(unbound(state, model.udm_workspace?.bindings)) }
                    : { label: "去预检运行", open: openPreflight }
                }
                request={async (op, body, signal) => (await call(op, session, grant, body, signal)).value}
              />
            )}
          </WordsProvider>
        )}
        {(() => {
          // The start card states access problems itself.
          const statusText = grant && !model && denied ? "" : message;
          const isAlert = Boolean(statusText && !isTransientMessage && statusText !== "正在整理流程图…");
          const shown = fault && fault.text === statusText && fault.context ? fault : null;
          const target = shown && model ? located(model.editor, shown.context) : null;
          return (
            <div role="status" data-tone={isAlert ? "alert" : "info"}>
              {statusText && (shown ? (
                <span className="aw-status-fault">
                  <span>{statusText}</span>
                  <code>{[shown.code, target?.label, shown.context?.component].filter(Boolean).join(" · ")}</code>
                </span>
              ) : <span className={layoutNotice ? mainPanel.layoutNotice : undefined}>{statusText}</span>)}
              {target && view === "model" && (
                <button type="button" className="aw-status-locate"
                  onClick={() => setRequestedNode({ id: target.id, project: model.project_id, type: target.type })}>
                  定位
                </button>
              )}
              {isAlert && fault?.text === statusText && fault.retry && (
                <Button variant="outline" size="sm" disabled={pending} onClick={fault.retry}>{fault.retryLabel}</Button>
              )}
              {isAlert && (
                <button
                  type="button"
                  className="aw-status-close"
                  aria-label="关闭状态提示"
                  onClick={() => setMessage("")}
                >
                  ×
                </button>
              )}
            </div>
          );
        })()}
      </section>
  );
}
export const inject = [
  "layout",
  "sidebarRightTabs",
  "sidebarRight",
  "slots",
  "commandUi",
  "inputTriggers",
  "sessions",
  "uiWorkspace",
];
export function apply(ctx) {
  const panelId = "dsh-autowatersimu-lite";
  const opener = createWorkbenchOpener(ctx);
  for (const command of [startCommand, bindCommand]) {
    const entry = command.entry as WorkbenchParams["aw_entry"];
    const open = (sessionId: string) => opener.open(sessionId, { aw_entry: entry });
    const action = {
      available: () => true,
      ui: { kind: "action", run: ({ sessionId }: { sessionId: string }) => open(sessionId) },
    };
    ctx.effect(() => ctx.commandUi.register({ ...action, name: command.title, description: () => command.description }));
    ctx.effect(() => ctx.slots.inject("conversation.chat.commandview", () =>
      ctx.slots.register({ name: "conversation.chat.commandview", key: command.name },
        ({ sessionId, node }: { sessionId: string; node: { outcome: WorkspaceCommandOutcome | null } }) =>
          <WorkspaceCommandReceipt command={command} outcome={node.outcome} reopen={() => open(sessionId)} />),
    ));
  }
  // Previous spellings still work on Enter without adding extra menu candidates.
  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: "/", name: "autowater-legacy", showGroupTitle: false, candidates: async () => [], onPick: () => undefined,
    async matchEnter({ sessionId }: { sessionId: string }, line: string) {
      const text = line.trim();
      const token = text.split(/\s/u, 1)[0];
      const command = [startCommand, bindCommand].find(c => token === "/" + c.name || token === "/" + c.title);
      if (!command) return;
      // A pasted legacy pairing command must never fall through to a model message.
      if (text !== token) throw new Error("请单独输入「/" + command.title + "」，再到右栏填写项目资料。");
      const scope = ctx.sessions.scope(sessionId);
      if (!scope) return;
      scope.bail(scope, "slash/input-consume-token", { guard: { kind: "bare-token", token } });
      opener.open(sessionId, { aw_entry: command.entry as WorkbenchParams["aw_entry"] });
      return "handled";
    },
  }));
  ctx.effect(() => ctx.slots.inject("main", function* () {
    yield ctx.slots.register({
      name: "main",
      key: panelId,
      children: { "autowater.entry": { kind: "single", scope: "session-maybe" } },
    }, ({ renderSlot }: { renderSlot: (name: "autowater.entry", props: Record<string, never>) => React.ReactNode }) =>
      <div className={mainPanel.page}>{renderSlot("autowater.entry", {})}</div>);
    // The left-sidebar entry: a full-size workbench, starting with the selected session; its 开始建模
    // card also lists the other bound sessions.
    yield ctx.slots.register({ name: "autowater.entry" }, ({ sessionId }: { sessionId?: string }) => (
      <ModelHome opener={opener} sessions={ctx.sessions.list} selected={sessionId}
        workbench={(session, navigation, startExtra) =>
          <Panel key={session} session={session} navigation={navigation} startExtra={startExtra} />} />
    ));
    yield ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
      name: "sidebar.panellist",
      id: panelId,
      label: "AutoWaterSimu Lite",
      order: 20,
    }, IconLayersOutlineRegular));
  }));
  ctx.effect(() =>
    ctx.slots.inject("tool.call.toolview", () =>
      ctx.slots.register(
        { name: "tool.call.toolview", key: "aw_read_result" },
        (props) => (
          <ResultCard {...props} open={(ref: unknown) => opener.open(props.sessionId, { aw_point: ref })} />
        ),
      ),
    ),
  );
  for (const key of ["aw_read_model", "aw_update_model", "aw_project", "aw_batch"])
    ctx.effect(() => ctx.slots.inject("tool.call.toolview", () =>
      ctx.slots.register({ name: "tool.call.toolview", key }, (props: ModelToolCardProps & { sessionId: string }) => (
        <ModelToolCard {...props} open={(params) => opener.open(props.sessionId, params)} />
      )),
    ));
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id: "dsh-autowatersimu-lite",
      kind: "autowater-lite",
      title: () => "水处理建模",
      guide: [
        {
          id: "water-model",
          order: 10,
          title: () => "水处理建模",
          description: () => "编辑进水 COD 和查看工艺图",
        },
      ],
    }),
  );
  ctx.effect(() =>
    ctx.slots.inject("sidebar.right.pane.tab", () =>
      ctx.slots.register(
        { name: "sidebar.right.pane.tab", key: "dsh-autowatersimu-lite" },
        ({ sessionId, useTabInfo }) => {
          const { tab } = useTabInfo();
          return (
            <Panel
              key={sessionId}
              session={sessionId}
              navigation={tab.navigation}
            />
          );
        },
      ),
    ),
  );
}
