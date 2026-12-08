// Properties of the selected node or edge, shown over the canvas only while something is
// selected (AutoWaterSimu's inspector bar): beside the canvas when wide, as a sheet when narrow.
import React, { type ReactNode } from "react";
import clsx from "clsx";
import glass from "./liquidGlass.module.css";
import css from "./CanvasInspector.module.css";

export default function CanvasInspector({
  kind,
  title,
  id,
  onClose,
  children,
}: {
  kind: string;
  title: string;
  id?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside className={clsx(glass.sheet, css.inspector)} aria-label="对象属性" onKeyDown={(e) => {
        // Esc inside a field discards that field's draft; elsewhere it closes the panel.
        if (e.key === "Escape" && !(e.target as HTMLElement).closest("input, textarea, select")) onClose();
      }}>
      <header className={css.head}>
        <div className={css.title}>
          <strong>{title}</strong>
          <small>
            {kind !== title && kind}
            {kind !== title && id && " · "}
            {id && <code>{id}</code>}
          </small>
        </div>
        <button type="button" className={css.close} aria-label="关闭属性面板" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className={css.body}>{children}</div>
    </aside>
  );
}
