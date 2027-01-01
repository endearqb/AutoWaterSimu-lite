// One way into the 水处理建模 tab: show the Conversation of a session, then open the
// workbench beside it in the right sidebar. Every entry (left sidebar, commands,
// tool cards) goes through here so the chat always stays in view.

export type WorkbenchParams = { aw_entry?: "start" | "bind"; aw_point?: unknown; aw_batch?: string };

type Observable<T> = { getSnapshot(): T; subscribe(fn: () => void): () => void };
type OpenerContext = {
  sidebarRight: {
    mounted: Observable<string | undefined>;
    openTabs: Observable<readonly { sessionId: string; kind: string }[]>;
    openTabIn(sessionId: string, kind: string, options?: { params?: WorkbenchParams }): void;
  };
  uiWorkspace: { openSession(target: string): void; startSession(workspaceId?: string): void };
  effect(fn: () => () => void): void;
};

const KIND = "autowater-lite";
// A navigation that never shows its session (refused, superseded) stops waiting after this.
const PATIENCE_MS = 10000;

export function createWorkbenchOpener(ctx: OpenerContext) {
  // The session the next on-screen change should open the workbench in; `null` session
  // means whichever session a new-session navigation brings up.
  let pending: { session: string | null; params: WorkbenchParams; until: number } | null = null;
  // The sidebar names the arriving session before its seat mints the session's store, and an
  // open before that does nothing. Open one frame later, and once more if no tab appeared.
  const opened = (sessionId: string) =>
    ctx.sidebarRight.openTabs.getSnapshot().some((tab) => tab.sessionId === sessionId && tab.kind === KIND);
  const place = (sessionId: string, params: WorkbenchParams) => {
    const open = () => ctx.sidebarRight.openTabIn(sessionId, KIND, { params });
    requestAnimationFrame(open);
    setTimeout(() => {
      if (ctx.sidebarRight.mounted.getSnapshot() === sessionId && !opened(sessionId)) open();
    }, 300);
  };
  ctx.effect(() =>
    ctx.sidebarRight.mounted.subscribe(() => {
      const shown = ctx.sidebarRight.mounted.getSnapshot();
      if (!pending || !shown) return;
      if (Date.now() > pending.until) {
        pending = null;
        return;
      }
      if (pending.session !== null && pending.session !== shown) return;
      const { params } = pending;
      pending = null;
      place(shown, params);
    }),
  );
  return {
    /** Show this session's Conversation and open its workbench beside it. */
    open(sessionId: string, params: WorkbenchParams = {}) {
      if (ctx.sidebarRight.mounted.getSnapshot() === sessionId) {
        pending = null;
        ctx.sidebarRight.openTabIn(sessionId, KIND, { params });
        return;
      }
      pending = { session: sessionId, params, until: Date.now() + PATIENCE_MS };
      ctx.uiWorkspace.openSession(sessionId);
    },
    /** Start a new session in the current or latest workspace and offer the project start card. */
    startNew() {
      pending = { session: null, params: { aw_entry: "start" }, until: Date.now() + PATIENCE_MS };
      ctx.uiWorkspace.startSession();
    },
  };
}
export type WorkbenchOpener = ReturnType<typeof createWorkbenchOpener>;
