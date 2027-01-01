// The way into a session that has no project open here yet: start from the sample or an
// imported model, or reopen the session's project with its recovery file. A card on the empty
// canvas, so the workbench appears in place once a project is open.
import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import glass from "./liquidGlass.module.css";
import css from "./StartCard.module.css";

/** A failed start or open, worded for the person; `code` is the host's error code. */
export class StartFailure extends Error {
  code?: string;
  kind?: "bound" | "picker" | "cancelled";
  constructor(message: string, code?: string, kind?: StartFailure["kind"]) {
    super(message);
    this.code = code;
    this.kind = kind;
  }
}

type Where = "default" | "pick";
type Ticket = { name: string; entries: [string, string][]; project: string } | { name: string; bad: true };
const IMPORT_LIMIT = 4 * 1024 * 1024;

/** Reads a recovery or pairing file: a JSON object of project ID → pairing code. */
async function readTicket(file: File): Promise<Ticket> {
  try {
    if (file.size > 4096) throw Error();
    const data = JSON.parse(await file.text());
    const entries = Object.entries(data ?? {}).filter(
      (e): e is [string, string] => typeof e[1] === "string" && /^[0-9a-f]{40,48}$/.test(e[1]),
    );
    if (!entries.length) throw Error();
    return { name: file.name, entries, project: entries[0][0] };
  } catch {
    return { name: file.name, bad: true };
  }
}

function short(id: string) {
  return id.length > 24 ? id.slice(0, 11) + "…" + id.slice(-6) : id;
}

export default function StartCard({
  entry,
  denied,
  projects,
  select,
  back,
  create,
  open,
  extra,
}: {
  entry: "start" | "bind" | null;
  /** The project this page last opened, when the host no longer accepts the page's credential. */
  denied: string | null;
  projects?: { id: string; name: string }[];
  select: (id: string) => Promise<void>;
  back?: () => void;
  create: (pick: boolean, file?: { name: string; text: string }, blank?: boolean) => Promise<void>;
  open: (project: string, ticket: string) => Promise<void>;
  /** More ways to start, below the card's own (the modelling page's other sessions). */
  extra?: React.ReactNode;
}) {
  const [view, setView] = useState<"start" | "recover" | "bound">(denied || entry === "bind" ? "recover" : "start");
  const [where, setWhere] = useState<Where>("default");
  const [busy, setBusy] = useState<"blank" | "sample" | "import" | "open" | null>(null);
  const [error, setError] = useState<StartFailure | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [manual, setManual] = useState({ project: "", code: "" });
  const [drag, setDrag] = useState<"import" | "ticket" | null>(null);
  const inFlight = useRef(false);
  const ticketRead = useRef(0);
  const importInput = useRef<HTMLInputElement>(null),
    ticketInput = useRef<HTMLInputElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const recovering = view !== "start" || !!denied;
  useEffect(() => {
    if (denied) setView("recover");
  }, [denied]);
  useEffect(() => {
    if (entry) heading.current?.focus();
    return () => { ticketRead.current++; };
  }, [entry]);
  // Moving between the start and recovery views keeps keyboard focus on the card.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus();
  }, [recovering]);

  async function attempt(kind: "blank" | "sample" | "import" | "open", run: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    try {
      await run();
    } catch (e) {
      const failure = e instanceof StartFailure ? e : new StartFailure(e instanceof Error ? e.message : String(e));
      if (failure.kind === "bound") {
        setView("bound");
        setError(null);
      } else if (failure.kind !== "cancelled") setError(failure);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }
  function startSample() {
    void attempt("sample", () => create(where === "pick"));
  }
  function startImport(file: File) {
    void attempt("import", async () => {
      if (file.size > IMPORT_LIMIT) throw new StartFailure(file.name + " 超过 4 MiB，无法导入。");
      await create(where === "pick", { name: file.name, text: await file.text() });
    });
  }
  async function takeTicket(file: File) {
    const revision = ++ticketRead.current;
    const selected = await readTicket(file);
    if (revision !== ticketRead.current) return;
    setError(null);
    if (entry && !("bad" in selected)) {
      if (selected.entries.length > 1) {
        setTicket({ ...selected, project: "" });
        return;
      }
      setTicket(selected);
      const [id, code] = selected.entries[0];
      await attempt("open", () => open(id, code));
    } else setTicket(selected);
  }
  const ready = ticket && !("bad" in ticket) ? ticket : null;
  const typed = manual.project.trim() && manual.code.trim();
  function openProject(e: React.FormEvent) {
    e.preventDefault();
    const project = ready ? ready.project : manual.project.trim();
    const code = ready ? (ready.entries.find(([id]) => id === ready.project)?.[1] ?? "") : manual.code.trim();
    if (!project || !code) return;
    void attempt("open", () => open(project, code));
  }
  const dropProps = (target: "import" | "ticket", take: (f: File) => void) => ({
    onDragEnter: (e: React.DragEvent) => {
      if (busy || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDrag(target);
    },
    onDragOver: (e: React.DragEvent) => {
      if (busy || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(null);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDrag(null);
      const file = e.dataTransfer.files[0];
      if (file && !busy) take(file);
    },
  });

  const alert = error && (
    <div className={css.alert} role="alert">
      <span className={css.dot} aria-hidden="true" />
      <div>
        <p>{error.message}</p>
        {error.kind === "picker" && (
          <div className={css.alertActions}>
            <Button size="sm" variant="outline" onClick={() => (setWhere("default"), setError(null))}>
              改用默认位置
            </Button>
          </div>
        )}
        {error.code && <p className={css.code}>{error.code}</p>}
      </div>
    </div>
  );
  const credit = (
    <a className={css.credit} href="https://github.com/endearqb/AutoWaterSimu" target="_blank" rel="noreferrer">
      AutoWaterSimu · endearqb
    </a>
  );

  if (!recovering)
    return (
      <section data-dsh-control className={clsx(glass.panel, css.card)} aria-labelledby="aw-start-title">
        <h2 id="aw-start-title" ref={heading} tabIndex={-1}>
          开始建模
        </h2>
        <p className={css.lede}>项目保存在本机；计算环境可稍后准备。</p>
        <div className={css.actions}>
          <Button variant="primary" size="sm" disabled={!!busy} aria-busy={busy === "blank"}
            onClick={() => void attempt("blank", () => create(where === "pick", undefined, true))}>
            空白 UDM 项目
          </Button>
        </div>
        <div className={css.tiles}>
          <button
            type="button"
            className={css.tile}
            aria-label="用混合槽示例开始"
            disabled={!!busy}
            aria-busy={busy === "sample"}
            onClick={startSample}
          >
            <span className={css.mini} aria-hidden="true">
              <i data-kind="input" />
              <u />
              <i />
              <u />
              <i data-kind="output" />
            </span>
            {busy === "sample" ? (
              <span className={css.busy}>
                <span className={css.spin} aria-hidden="true" />
                {where === "pick" ? "在系统窗口中选择文件夹…" : "正在创建…"}
              </span>
            ) : (
              <span>
                <b>用混合槽示例开始</b>
                <small>进水 → 混合槽 → 排口</small>
              </span>
            )}
          </button>
          <button
            type="button"
            className={css.tile}
            data-drag={drag === "import" || undefined}
            aria-label="导入模型"
            disabled={!!busy}
            aria-busy={busy === "import"}
            onClick={() => importInput.current?.click()}
            {...dropProps("import", startImport)}
          >
            <span className={css.drop}>拖入 .json，或点击选择</span>
            {busy === "import" ? (
              <span className={css.busy}>
                <span className={css.spin} aria-hidden="true" />
                {where === "pick" ? "在系统窗口中选择文件夹…" : "正在导入…"}
              </span>
            ) : (
              <span>
                <b>导入模型</b>
                <small>AutoWaterSimu 导出 · ≤ 4 MiB</small>
              </span>
            )}
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".json,application/json"
            aria-label="导入模型文件"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) startImport(file);
            }}
          />
        </div>
        {!projects && <div className={css.where}>
          <span id="aw-start-where">保存到</span>
          <div className={css.choice} role="radiogroup" aria-labelledby="aw-start-where">
            {(
              [
                ["default", "默认位置"],
                ["pick", "选择文件夹…"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                tabIndex={where===value ? 0 : -1}
                onKeyDown={e=>{
                  if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(e.key)) return;
                  e.preventDefault();
                  const first=e.key==="Home" || (e.key!=="End" && value==="pick");
                  const choices=e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
                  const next=choices?.[first?0:1];
                  next?.focus();
                  next?.click();
                }}
                aria-checked={where === value}
                disabled={!!busy}
                onClick={() => {
                  setWhere(value);
                  if (error?.kind === "picker") setError(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>}
        {alert}
        {extra}
        <div className={css.foot}>
          {back ? <button type="button" className={css.link} disabled={!!busy} onClick={back}>返回当前项目</button> : <span>
            已有项目？
            <button type="button" className={css.link} disabled={!!busy} onClick={() => (setView("recover"), setError(null))}>
              用恢复文件打开
            </button>
          </span>}
          {credit}
        </div>
      </section>
    );

  const [title, lede] = denied
    ? ["无法打开本会话的项目", "本页保存的凭据已失效。用恢复文件重新打开，项目和运行记录都还在。"]
    : view === "bound"
      ? ["这个会话已有项目", "本页没有它的凭据。用该项目的恢复文件重新打开。"]
      : entry === "bind"
        ? ["绑定项目", projects ? "选择本会话的项目，或使用恢复文件重新绑定。" : "选择「恢复项目.json」或配对文件，工作台会自动绑定所选项目。"]
        : ["用恢复文件打开", "在原会话中选择项目工作区里的「恢复项目.json」。"];
  return (
    <section data-dsh-control className={clsx(glass.panel, css.card)} aria-labelledby="aw-start-title">
      <h2 id="aw-start-title" ref={heading} tabIndex={-1}>
        {!denied && !(entry === "bind" && back) && (
          <button
            type="button"
            className={css.back}
            aria-label="返回开始建模"
            disabled={!!busy}
            onClick={() => (setView("start"), setError(null))}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3.5 5.5 8l4.5 4.5" />
            </svg>
          </button>
        )}
        {title}
      </h2>
      <p className={css.lede}>{lede}</p>
      {projects && <label className={css.pick}>
        本会话的项目
        <select value="" disabled={!!busy} onChange={e => {
          const id = e.target.value;
          if (id) void attempt("open", () => select(id));
        }}>
          <option value="" disabled>选择项目</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>}
      {denied && <p className={css.code}>PROJECT_ACCESS_DENIED · {short(denied)}</p>}
      <form onSubmit={openProject}>
        {ticket ? (
          <div className={css.ticket} data-bad={"bad" in ticket || undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 3.5h8l4 4v13H6zM14 3.5v4h4" />
              <path d={"bad" in ticket ? "M10 12l4 4M14 12l-4 4" : "M9 14l2 2 4-4.5"} />
            </svg>
            <b title={ready?.project}>{ready?.project ? short(ready.project) : ticket.name}</b>
            <small>{ready ? ticket.name + " · 配对码已读取" : "没有找到项目和配对码"}</small>
            <button type="button" className={css.remove} aria-label="移除文件" disabled={!!busy} onClick={() => setTicket(null)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={css.zone}
            data-drag={drag === "ticket" || undefined}
            disabled={!!busy}
            onClick={() => ticketInput.current?.click()}
            {...dropProps("ticket", (f) => void takeTicket(f))}
          >
            <b>拖入恢复文件</b>
            <span>或点击选择 · 恢复项目.json 或配对文件</span>
          </button>
        )}
        <input
          ref={ticketInput}
          type="file"
          accept=".json,application/json"
          aria-label="读取本机配对文件"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void takeTicket(file);
          }}
        />
        {ready && ready.entries.length > 1 && (
          <label className={css.pick}>
            项目
            <select value={ready.project} disabled={!!busy} onChange={(e) => {
              const project = e.target.value;
              setTicket({ ...ready, project });
              const chosen = ready.entries.find(([id]) => id === project);
              if (entry && chosen) void attempt("open", () => open(...chosen));
            }}>
              {entry && <option value="" disabled>选择要绑定的项目</option>}
              {ready.entries.map(([id], i) => (
                <option key={id} value={id}>
                  {"项目 " + (i + 1) + " · " + short(id)}
                </option>
              ))}
            </select>
          </label>
        )}
        {alert}
        {!ready && (
          <details className={css.manual}>
            <summary>手动输入项目 ID 和配对码</summary>
            <div className={css.fields}>
              <label htmlFor="aw-start-project">项目</label>
              <input
                id="aw-start-project"
                aria-label="已有项目 ID"
                className={css.mono}
                list="aw-legacy-projects"
                autoComplete="off"
                value={manual.project}
                onChange={(e) => setManual({ ...manual, project: e.target.value })}
              />
              <datalist id="aw-legacy-projects">
                <option>A</option>
                <option>B</option>
              </datalist>
              <label htmlFor="aw-start-code">配对码</label>
              <input
                id="aw-start-code"
                type="password"
                autoComplete="off"
                value={manual.code}
                onChange={(e) => setManual({ ...manual, code: e.target.value })}
              />
            </div>
          </details>
        )}
        <div className={css.actions}>
          <Button type="submit" variant="primary" size="sm" disabled={!!busy || !(ready ? ready.project : typed)} aria-busy={busy === "open"}>
            {busy === "open" ? "正在打开…" : entry ? "绑定项目" : "打开项目"}
          </Button>
        </div>
      </form>
      <div className={css.foot}>
        {back ? <button type="button" className={css.link} disabled={!!busy} onClick={back}>返回当前项目</button> : <span />}
        {credit}
      </div>
    </section>
  );
}

/** The workbench chrome while the project loads, so the canvas does not jump when it arrives. */
export function StartLoading() {
  return (
    <div className={css.loading}>
      <span className={clsx(glass.capsule, css.bone)} data-at="left" />
      <span className={clsx(glass.capsule, css.bone)} data-at="centre" />
      <span className={clsx(glass.capsule, css.bone)} data-at="right" />
      <span className={clsx(glass.capsule, css.bone)} data-at="dock" />
      <span className={css.loadingText} role="status">
        <span className={css.spin} aria-hidden="true" />
        正在读取项目
      </span>
    </div>
  );
}

/** The 开始建模 card on the modelling page before any session is chosen: only `children`. */
export function StartShell({ children }: { children: React.ReactNode }) {
  return (
    <section data-dsh-control className={clsx(glass.panel, css.card)} aria-labelledby="aw-start-title">
      <h2 id="aw-start-title">开始建模</h2>
      {children}
    </section>
  );
}
