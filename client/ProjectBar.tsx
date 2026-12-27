// Floating top capsule inside the canvas: active project switcher, 新建 menu for
// infrequent project actions, and compact model size on wide layouts.
import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Button, Input, Menu, type MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives";
import type { AgentMode } from "./api";
import glass from "./liquidGlass.module.css";
import css from "./ProjectBar.module.css";

export type ProjectMenuEntry = MenuEntry & { run?: () => void; submenu?: readonly ProjectMenuEntry[] };

// Menu data without callbacks, and the callback of any row, nested rows included.
const entries = (list: readonly ProjectMenuEntry[]): MenuEntry[] =>
  list.map(({ run: _run, ...entry }) => ("submenu" in entry && entry.submenu ? { ...entry, submenu: entries(entry.submenu) } : entry));
const runner = (list: readonly ProjectMenuEntry[], id: string): (() => void) | undefined => {
  for (const entry of list) {
    if (entry.id === id) return entry.run;
    const found = entry.submenu && runner(entry.submenu, id);
    if (found) return found;
  }
};

/** Edits the active project's name in place: Enter or leaving the field saves, Escape cancels. */
function NameEditor({ name, rename, close }: { name: string; rename: (name: string) => Promise<boolean | undefined>; close: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(name);
  const [failed, setFailed] = useState(false);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  async function commit() {
    if (done.current) return;
    done.current = true;
    const next = text.trim();
    if (!next || next === name) return close();
    if (await rename(next)) close();
    else {
      done.current = false;
      setFailed(true);
    }
  }
  return (
    <Input
      ref={input}
      data-dsh-control
      className={css.name}
      aria-label="项目名称"
      aria-invalid={failed || undefined}
      maxLength={60}
      value={text}
      onChange={(e) => {
        setFailed(false);
        setText(e.target.value);
      }}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          done.current = true;
          close();
        }
      }}
    />
  );
}

export default function ProjectBar({
  items,
  active,
  disabled,
  select,
  actions,
  summary,
  renaming,
  rename,
  closeRename,
  mode,
  setMode,
}: {
  items: { id: string; name: string }[];
  active: string;
  disabled: boolean;
  select: (id: string) => void;
  actions: ProjectMenuEntry[];
  summary: string;
  renaming: boolean;
  rename: (name: string) => Promise<boolean | undefined>;
  closeRename: () => void;
  mode: AgentMode;
  setMode: (mode: AgentMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = items.find((p) => p.id === active)?.name ?? active;
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const p of items) {
    if (seen.has(p.name)) repeated.add(p.name);
    seen.add(p.name);
  }
  return (
    <div className={clsx(glass.capsule, css.bar)}>
      {renaming ? (
        <NameEditor key={active} name={current} rename={rename} close={closeRename} />
      ) : (
      <label className={css.project}>
        <span className={css.srOnly}>当前项目</span>
        <select aria-label="当前项目" title={current} value={active} disabled={disabled} onChange={(e) => select(e.target.value)}>
          {items.map((p) => (
            <option value={p.id} key={p.id}>
              {repeated.has(p.name) ? p.id.slice(-6) + " · " + p.name : p.name}
            </option>
          ))}
        </select>
      </label>
      )}
      <Menu
        className={css.menu}
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        portal
        items={entries(actions)}
        onSelect={(id) => {
          setOpen(false);
          runner(actions, id)?.();
        }}
        anchor={
          <Button
            data-dsh-control
            variant="outline"
            size="sm"
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled || renaming}
            onClick={() => setOpen((v) => !v)}
          >
            新建
            <svg viewBox="0 0 16 16" aria-hidden="true" className={css.chevron}>
              <path d="M4 6l4 4 4-4" />
            </svg>
          </Button>
        }
      />
      <select className={css.mode} aria-label="Agent 模式" value={mode} disabled={disabled}
        title="全自动仅在当前会话的当前项目生效，切换项目或重启后需重新开启"
        data-compact={mode === "full_auto" ? "全自动" : undefined}
        data-auto={mode !== "confirm" || undefined} onChange={(e) => setMode(e.target.value as AgentMode)}>
        <option value="confirm">每次确认</option>
        <option value="auto">自动应用</option>
        <option value="full_auto">全自动（含运行）</option>
      </select>
      <span className={css.divider} aria-hidden="true" />
      <span className={css.summary}>{summary}</span>
    </div>
  );
}
