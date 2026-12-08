// The 开始建模 card's way to other modelling sessions on the modelling page: start one in a new
// session, or show one whose project is already bound. Rows carry names only, never credentials.
import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { listBoundSessions, type BoundSession } from "./api";
import css from "./BoundSessions.module.css";

export type SessionList = {
  getSnapshot(): { byId: Record<string, { title?: string; displayTitle: string; updatedAt: number } | undefined> };
  subscribe(fn: () => void): () => void;
};

const when = (t: number) => new Date(t).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
// Bindings change from this page and from chats; an open card follows them.
const REFRESH_MS = 5000;

export default function BoundSessions({ sessions, current, pick, startNew, primary }: {
  sessions: SessionList;
  /** The session whose workbench is shown, marked in the list. */
  current?: string;
  pick: (session: string) => void;
  startNew: () => void;
  /** With no session to start in, 新会话开始建模 is the card's main action. */
  primary?: boolean;
}) {
  const [bound, setBound] = useState<BoundSession[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const list = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot);
  useEffect(() => {
    let live = true;
    const load = () =>
      listBoundSessions()
        .then((rows) => {
          if (!live) return;
          setBound(rows);
          setFailure(null);
        })
        .catch((e: Error) => live && setFailure(e.message));
    void load();
    const timer = setInterval(() => !document.hidden && void load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [attempt]);
  // Archived or deleted sessions are absent from the session list and are not offered.
  const rows = useMemo(
    () =>
      (bound ?? [])
        .flatMap((b) => {
          const s = list.byId[b.session_id];
          return s ? [{ ...b, title: s.displayTitle, updatedAt: s.updatedAt }] : [];
        })
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [bound, list],
  );
  return (
    <section className={css.sessions} aria-labelledby="aw-bound-sessions" data-primary={primary || undefined}>
      <div className={css.head}>
        <h3 id="aw-bound-sessions">已绑定项目的会话</h3>
        <Button variant={primary ? "primary" : "outline"} size="sm" onClick={startNew}>新会话开始建模</Button>
      </div>
      {failure ? (
        <p className={css.failure} role="alert">
          无法读取 · {failure}
          <Button variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>重试</Button>
        </p>
      ) : bound === null ? (
        <p className={css.muted} role="status">正在读取…</p>
      ) : (
        rows.length > 0 && (
          <ul className={css.list}>
            {rows.map((r) => (
              <li key={r.session_id}>
                <button type="button" className={css.row} aria-current={r.session_id === current || undefined}
                  disabled={r.session_id === current} onClick={() => pick(r.session_id)}>
                  <span className={css.session}>{r.title}</span>
                  <span className={css.project}>
                    {r.project_name}
                    {r.projects > 1 && " 等 " + r.projects + " 个项目"}
                  </span>
                  <time className={css.time} dateTime={new Date(r.updatedAt).toISOString()}>{when(r.updatedAt)}</time>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
}
