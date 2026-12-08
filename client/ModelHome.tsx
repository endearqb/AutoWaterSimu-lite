// The AutoWaterSimu page in the main area: the chosen session's workbench at full size. Other
// modelling sessions are reached from the canvas's 开始建模 card, which 「开始建模」 in the header
// opens; 「在对话中继续」 goes to the shown session's chat with the workbench in the right sidebar.
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import BoundSessions, { type SessionList } from "./BoundSessions";
import { StartShell } from "./StartCard";
import type { WorkbenchOpener } from "./openWorkbench";
import css from "./ModelHome.module.css";

export type StartNavigation = { revision: number; params: { aw_entry: "start" } };

export default function ModelHome({ opener, sessions, selected, workbench }: {
  opener: WorkbenchOpener;
  sessions: SessionList;
  /** The session selected in DSH, if any; shown first. */
  selected?: string;
  workbench: (session: string, navigation: StartNavigation | undefined, startExtra: React.ReactNode) => React.ReactNode;
}) {
  const [shown, setShown] = useState(selected);
  // Each press asks the workbench for its 开始建模 card again, even after 「返回当前项目」.
  const [asked, setAsked] = useState(0);
  // A session without its own title yet would otherwise be named after its folder.
  const list = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot);
  useEffect(() => {
    setShown(selected);
    setAsked(0);
  }, [selected]);
  const show = (session: string) => {
    setShown(session);
    setAsked(0);
  };
  const others = (primary?: boolean) => (
    <BoundSessions sessions={sessions} current={shown} pick={show} startNew={() => opener.startNew()} primary={primary} />
  );
  return (
    <div className={css.page}>
      <header className={css.header} data-window-drag>
        <h1 className={css.title}>{shown ? list.byId[shown]?.title || "新会话" : "水处理建模"}</h1>
        {shown && (
          <>
            <Button variant="ghost" size="sm" onClick={() => setAsked((n) => n + 1)}>开始建模</Button>
            <Button variant="outline" size="sm" onClick={() => opener.open(shown)}>在对话中继续</Button>
          </>
        )}
      </header>
      <div className={css.work}>
        {shown ? (
          workbench(shown, asked ? { revision: asked, params: { aw_entry: "start" } } : undefined, others())
        ) : (
          <section className="aw-workspace" data-view="start" aria-label="水处理建模">
            <StartShell>{others(true)}</StartShell>
          </section>
        )}
      </div>
    </div>
  );
}
