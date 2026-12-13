// Floating top-right Liquid Glass view switcher for the full-bleed
// model canvas, with an inline topbar mode when viewing non-canvas tabs (Results / UDM).
import React from "react";
import clsx from "clsx";
import { IconGaugeOutlineRegular, IconLayersOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import glass from "./liquidGlass.module.css";
import css from "./WorkspaceNav.module.css";

export interface WorkspaceNavTab {
  key: string;
  label: React.ReactNode;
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
        {tabs.map((tab) => {
          const label = typeof tab.label === "string" ? tab.label : undefined;
          const Icon = tab.key === "model" ? IconLayersOutlineRegular
            : tab.key === "result" ? IconGaugeOutlineRegular : null;
          return (
            <button
              key={tab.key}
              type="button"
              className={css.tab}
              aria-label={label}
              title={label}
              aria-pressed={tab.active}
              onClick={() => onSelect(tab.key)}
            >
              {label && Icon ? (
                <>
                  <Icon size={16} className={css.icon} />
                  <span className={css.label}>{label}</span>
                </>
              ) : tab.label}
            </button>
          );
        })}
      </nav>
      <span className={css.srOnly} data-testid="revision">{fullRevision}</span>
    </div>
  );
}
