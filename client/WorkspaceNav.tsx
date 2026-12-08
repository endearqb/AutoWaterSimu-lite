// Floating top-right Liquid Glass view switcher & revision status pill for the full-bleed
// model canvas, with an inline topbar mode when viewing non-canvas tabs (Results / UDM).
import React from "react";
import clsx from "clsx";
import glass from "./liquidGlass.module.css";
import css from "./WorkspaceNav.module.css";

export interface WorkspaceNavTab {
  key: string;
  label: string;
  active: boolean;
}

export default function WorkspaceNav({
  tabs,
  onSelect,
  modelName,
  revision,
  floating,
}: {
  tabs: WorkspaceNavTab[];
  onSelect: (key: string) => void;
  modelName?: string;
  revision: number;
  floating: boolean;
}) {
  const fullRevision = `${modelName ?? ""} · 修订 ${revision}`;
  if (!floating) {
    return (
      <header className="aw-topbar">
        <nav className="aw-view-tabs" aria-label="工作区视图">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={tab.active}
              onClick={() => onSelect(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <span data-testid="revision">{fullRevision}</span>
      </header>
    );
  }

  return (
    <div className={clsx(glass.capsule, css.pill)}>
      <nav className={css.tabs} aria-label="工作区视图">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            className={css.tab}
            aria-pressed={tab.active}
            onClick={() => onSelect(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <span className={css.divider} aria-hidden="true" />
      <span className={css.revision} data-testid="revision" title={fullRevision} aria-label={fullRevision}>
        {modelName && <span className={css.srOnly}>{modelName} · </span>}
        <span>修订 {revision}</span>
      </span>
    </div>
  );
}
