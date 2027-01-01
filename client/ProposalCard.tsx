import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import glass from "./liquidGlass.module.css";
import css from "./ProposalCard.module.css";
import type { Group } from "./proposalPreview";
import CopyCode, { codes } from "./CopyCode";
import CapacityReadout, {type Capacity} from "./CapacityReadout";

export type CatalogSource = { entry_id: string; label?: string; version: number; source?: string; source_sha256: string; entry_sha256: string };

export const ended: Record<string, string> = {
  stale: "修订冲突",
  expired: "已过期",
  cancelled: "已取消",
  superseded: "已被替换",
};

export function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={css.close} aria-label={label} onClick={onClick}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}

/** Room the canvas leaves a card: an inspector beside it, a sheet docked below it. */
export type Room = { beside?: boolean; below?: number };
export const roomProps = (room?: Room) => ({
  "data-beside": room?.beside || undefined,
  style: room?.below ? { maxHeight: "calc(100% - " + (room.below + 84) + "px)" } : undefined,
});

/** Minutes and seconds left before a pending proposal lapses. */
export function useRemaining(expiresAt?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  if (!expiresAt) return "";
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));
  return left ? "剩 " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " 有效" : "即将过期";
}

export function StatusPill({ tone, children }: { tone: "pending" | "ok" | "bad" | "plain"; children: React.ReactNode }) {
  return (
    <span className={css.pill} data-tone={tone}>
      {children}
    </span>
  );
}

export type ProposalDecision = "approve" | "approve_and_continue" | "reject";
export function ProposalActions({ fromChat, confirmLabel, busy, decide }: {
  fromChat: boolean; confirmLabel: string; busy: boolean; decide: (decision: ProposalDecision) => void;
}) {
  return <>
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => decide("reject")}>拒绝</Button>
    {fromChat && <Button variant="outline" size="sm" disabled={busy} onClick={() => decide("approve")}>仅应用</Button>}
    <Button variant="primary" size="sm" disabled={busy} onClick={() => decide(fromChat ? "approve_and_continue" : "approve")}>
      {fromChat ? "确认并继续" : confirmLabel}
    </Button>
  </>;
}

/** An agent's parameter or topology proposal, waiting on the canvas for the engineer's decision. */
export default function ProposalCard({
  label,
  title,
  bindingCount,
  capacity,
  fromChat,
  groups,
  sources,
  status,
  baseRevision,
  revision,
  appliedRevision,
  expiresAt,
  keep,
  saved,
  undo,
  busy,
  focus,
  setFocus,
  decide,
  onDismiss,
  onBottom,
  room,
}: {
  /** Accessible name of the card: 参数变更审阅 or 拓扑变更审阅. */
  label: string;
  title: string;
  bindingCount?:number;
  capacity?:Capacity;
  fromChat: boolean;
  groups: Group[];
  sources?: CatalogSource[];
  status: string;
  baseRevision: number;
  revision: number;
  appliedRevision?: number;
  expiresAt?: number;
  keep?: string;
  /** Both automatic edits and confirmed combined edits can be undone. */
  saved?: { automatic: boolean; undoable: boolean; undoneRevision?: number };
  undo?: () => void;
  busy: boolean;
  focus: string | null;
  setFocus: (id: string | null) => void;
  decide: (decision: ProposalDecision) => void;
  onDismiss: () => void;
  /** Reports where the open card ends, so the canvas can fit the diagram below it. */
  onBottom?: (px: number) => void;
  room?: Room;
}) {
  const [folded, setFolded] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !onBottom) return;
    const report = () => onBottom(el.offsetTop + el.offsetHeight);
    const observer = new ResizeObserver(report);
    observer.observe(el);
    report();
    return () => observer.disconnect();
  }, [folded, status, onBottom]);
  const remaining = useRemaining(status === "pending" ? expiresAt : undefined);
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  const summary = groups.length === 1 && groups[0].rows.length === 1
    ? groups[0].title.split(" · ")[0] + " " + groups[0].rows[0].what + " " + (groups[0].rows[0].from ? groups[0].rows[0].from + " → " : "") + groups[0].rows[0].to + (groups[0].rows[0].unit ? " " + groups[0].rows[0].unit : "")
    : title + " · " + count + " 项改动";
  // A decision the engineer just made reads as a passing note; one that can still be undone stays.
  const undoable = !!saved?.undoable;
  useEffect(() => {
    if (!["applied", "rejected", "undone"].includes(status) || undoable) return;
    const timer = setTimeout(onDismiss, status === "applied" ? 8000 : 4000);
    return () => clearTimeout(timer);
  }, [status, undoable]);
  if (status === "applied" || status === "rejected" || status === "undone")
    return (
      <div className={clsx(glass.sheet, css.toast)} role="status" data-dsh-control data-aw-toast data-beside={room?.beside || undefined}>
        {status === "applied" ? <StatusPill tone="ok">{saved?.automatic ? "已自动应用" : "已应用"}</StatusPill>
          : <StatusPill tone="plain">{status === "undone" ? "已撤销" : "已拒绝"}</StatusPill>}
        <span className={css.toastText}>
          {status === "applied" ? summary + " · 修订 " + appliedRevision
            : status === "undone" ? summary + " · 修订 " + saved?.undoneRevision : summary}
        </span>
        {undoable && undo && (
          <Button variant="outline" size="sm" disabled={busy} onClick={undo}>{status === "undone" ? "继续撤销" : "撤销"}</Button>
        )}
        <CloseButton label="关闭提示" onClick={onDismiss} />
      </div>
    );
  const pending = status === "pending";
  if (pending && folded)
    return (
      <div className={clsx(glass.sheet, css.folded)} role="region" aria-label={label} data-dsh-control data-beside={room?.beside || undefined}>
        <StatusPill tone="pending">待确认</StatusPill>
        <span className={css.toastText}>{summary}</span>
        <Button variant="outline" size="sm" onClick={() => setFolded(false)}>
          展开
        </Button>
      </div>
    );
  return (
    <section
      ref={box}
      className={clsx(glass.sheet, css.card)}
      role="region"
      aria-label={label}
      data-dsh-control
      {...roomProps(room)}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (pending) {
          setFocus(null);
          setFolded(true);
        } else onDismiss();
      }}
    >
      <header className={css.head}>
        <div className={css.heading}>
          <h2 className={css.title}>
            {title}
            {pending ? <StatusPill tone="pending">待确认</StatusPill> : <StatusPill tone="bad">{ended[status] ?? status}</StatusPill>}
          </h2>
          <p className={css.meta}>
            {bindingCount ? "基于修订 " + baseRevision + " · " + bindingCount + " 个反应池" :
              (fromChat ? "助手的提案 · " : "") + "基于修订 " + baseRevision + " · " + count + " 项改动"}
          </p>
        </div>
        {pending ? (
          <button
            type="button"
            className={css.close}
            aria-label="收起提案"
            onClick={() => {
              setFocus(null);
              setFolded(true);
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 10.5h8" />
            </svg>
          </button>
        ) : (
          <CloseButton label="关闭提案" onClick={onDismiss} />
        )}
      </header>
      <div className={css.body}>
        {capacity && <CapacityReadout value={capacity}/>}
        {status === "stale" && (
          <p className={css.note} data-tone="bad">
            项目已更新到修订 {revision}，这份提案基于修订 {baseRevision}，不能再应用。需要时请让助手按当前修订重新预览。
          </p>
        )}
        {status === "expired" && <p className={css.note}>提案超过有效期未确认，已失效。需要时请让助手重新预览。</p>}
        {(status === "cancelled" || status === "superseded") && (
          <p className={css.note}>{status === "superseded" ? "助手已给出新的提案。" : "提案已取消。"}</p>
        )}
        {groups.map((g, gi) => (
          <div
            key={gi}
            role="group"
            aria-label={g.title}
            style={{ "--verb": Math.max(2, ...g.rows.map((r) => r.verb.length)) * 12 + 2 + "px" } as React.CSSProperties}
          >
            <div className={css.group}>
              <b>{g.title}</b>
              {g.note && <span>{g.note}</span>}
            </div>
            {g.rows.map((r, i) => (
              <React.Fragment key={i}>
                <button
                  type="button"
                  className={css.row}
                  disabled={!r.ids.length}
                  aria-pressed={r.ids.length ? focus === r.ids[0] : undefined}
                  onClick={() => setFocus(focus === r.ids[0] ? null : r.ids[0])}
                >
                  <span className={css.verb} data-diff={r.diff}>
                    {r.verb}
                  </span>
                  <span className={css.what}>
                    {r.what}
                    {r.sym && <span className={css.sym}>{r.sym}</span>}
                    {r.sub && <small>{r.sub}</small>}
                  </span>
                  <span className={clsx(css.value, r.mono && css.mono)} title={r.full ? "完整值 " + r.full : undefined}>
                    {r.from !== undefined && (
                      <>
                        <del>{r.from}</del>
                        <i aria-label="改为"> → </i>
                      </>
                    )}
                    <b>{r.to}</b>
                    {r.unit && r.to && <u>{r.unit}</u>}
                  </span>
                </button>
                {r.more && (
                  <details className={css.more}>
                    <summary>{r.more.summary}</summary>
                    <dl>
                      {r.more.items.map((m, j) => (
                        <React.Fragment key={j}>
                          <dt>
                            {m.name}
                            {m.sym && <span className={css.sym}>{m.sym}</span>}
                          </dt>
                          <dd>{m.value}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                  </details>
                )}
              </React.Fragment>
            ))}
          </div>
        ))}
        {!!sources?.length && (
          <details className={css.more} data-wide>
            <summary>来源与校验</summary>
            {sources.map((s, i) => (
              <div key={i} className={css.source}>
                <p>{[s.label ?? s.entry_id, "第 " + s.version + " 版", s.source].filter(Boolean).join(" · ")}</p>
                <div className={codes}>
                  <CopyCode label="条目" value={s.entry_sha256} />
                  <CopyCode label="来源" value={s.source_sha256} />
                </div>
              </div>
            ))}
          </details>
        )}
        {pending && keep && <p className={css.keep}>{keep}</p>}
      </div>
      {pending && (
        <footer className={css.foot}>
          <span className={css.meta}>{remaining}</span>
          <ProposalActions fromChat={fromChat} confirmLabel="确认应用" busy={busy} decide={decide} />
        </footer>
      )}
    </section>
  );
}

/** A file that could not be imported: why, and its contents read-only. The project is untouched. */
export function ImportNotice({
  name,
  version,
  raw,
  onPick,
  onClose,
  room,
}: {
  name: string;
  /** The file's schema version when the plugin does not read it; absent when the host refused the file. */
  version?: string;
  raw: string;
  onPick: () => void;
  onClose: () => void;
  room?: Room;
}) {
  return (
    <section
      className={clsx(glass.sheet, css.card)}
      role="region"
      aria-label="导入诊断"
      data-dsh-control
      {...roomProps(room)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className={css.head}>
        <div className={css.heading}>
          <h2 className={css.title}>
            无法导入 {name}
            <StatusPill tone="bad">{version ? "版本不符" : "未通过校验"}</StatusPill>
          </h2>
          <p className={css.meta}>当前项目未改动</p>
        </div>
        <CloseButton label="关闭诊断" onClick={onClose} />
      </header>
      <div className={css.body}>
        <p className={css.note} data-tone="bad">
          {version ? (
            <>
              文件版本为 <code>{version}</code>，此插件支持 <code>aw_project</code> 和 <code>canvas_graph</code> 的 v1、v2 文件。
            </>
          ) : (
            "文件内容没有通过项目校验，原因见画布底部的提示。"
          )}
        </p>
        <details className={css.raw}>
          <summary>查看文件内容（只读）</summary>
          <pre>{raw}</pre>
        </details>
      </div>
      <footer className={css.foot}>
        <Button variant="ghost" size="sm" onClick={onClose}>
          关闭
        </Button>
        <Button variant="outline" size="sm" onClick={onPick}>
          选择其他文件
        </Button>
      </footer>
    </section>
  );
}
