// Long identifiers (run IDs, SHA-256 digests) shown short, each with a button that copies all of it.
import React, { useEffect, useState } from "react";
import { writeClipboard } from "@deepseek-ai/dsh-client-ui-primitives";
import css from "./CopyCode.module.css";
import { short } from "./readable";

/** The grid that lines up label, code and copy button; put CopyCode rows inside it. */
export const codes = css.codes;

export default function CopyCode({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1400);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <>
      <span>{label}</span>
      <code title={value}>{short(value)}</code>
      <button type="button" className={css.copy} aria-label={"复制" + label}
        onClick={async () => setState((await writeClipboard(value)) ? "done" : "failed")}>
        {state === "done" ? "已复制" : state === "failed" ? "无法复制" : "复制"}
      </button>
    </>
  );
}
