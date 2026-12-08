// A long path or ID kept to one line: the middle gives way first, so its start and file name
// stay readable, and a button copies the whole text.
import React, { useEffect, useState } from "react";
import clsx from "clsx";
import css from "./CopyText.module.css";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={css.copy}
      data-state={state}
      aria-label={"复制" + label}
      title={"复制" + label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("done");
        } catch {
          setState("failed");
        }
      }}
    >
      {state === "done" ? (
        "✓ 已复制"
      ) : state === "failed" ? (
        "请手动选中复制"
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5.5 5.5h7v8h-7zM3.5 10.5v-8h7" />
        </svg>
      )}
    </button>
  );
}

export default function CopyText({ text, label, className }: { text: string; label: string; className?: string }) {
  // Keep the file name or ID suffix; the head gives way first.
  const tail = Math.min(16, Math.ceil(text.length / 2));
  return (
    <span className={clsx(css.row, className)}>
      <span className={css.text} title={text}>
        <span className={css.head}>{text.slice(0, text.length - tail)}</span>
        <span className={css.tail}>{text.slice(text.length - tail)}</span>
      </span>
      <CopyButton text={text} label={label} />
    </span>
  );
}
