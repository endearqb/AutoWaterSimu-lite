// The upstream node table's revision-aware cell: a field keeps its draft until the host accepts it.
import React, { useRef, useState } from "react";
import css from "./DataPanel.module.css";

export function Cell({
  label,
  value,
  revision,
  onCommit,
  numeric = false,
  highlight = false,
  proposed = false,
  placeholder = "未填写",
}) {
  const [draft, setDraft] = useState(null),
    cancelled = useRef(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function finish(rebase = false) {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      setError("");
      return;
    }
    if (!draft) return;
    if (draft.text === draft.original) {
      setDraft(null);
      return;
    }
    const next = numeric
      ? draft.text.trim() === ""
        ? null
        : Number(draft.text)
      : draft.text;
    if (numeric && next !== null && !Number.isFinite(next)) {
      setError("请输入有限数值");
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      if (await onCommit(next, rebase === true ? revision : draft.revision)) {
        setDraft(null);
        setError("");
      } else
        setError(
          "草稿未保存，当前值 " +
            String(value ?? "未填写") +
            "。请核对后重试或按 Esc 放弃。",
        );
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <input
        className={css.cell}
        readOnly={saving}
        aria-invalid={!!error}
        aria-label={label}
        data-ai-changed={highlight || undefined}
        data-ai-proposed={proposed || undefined}
        title={proposed ? "Agent 建议 · 待确认" : highlight ? "Agent 修改 · 已应用" : undefined}
        value={draft?.text ?? String(value ?? "")}
        placeholder={placeholder}
        onFocus={() =>
          setDraft(
            (prev) =>
              prev ?? {
                text: String(value ?? ""),
                original: String(value ?? ""),
                revision,
              },
          )
        }
        onChange={(e) => {
          setError("");
          setDraft((d) => ({ ...d, text: e.target.value }));
        }}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
      {error && (
        <small role="alert" className={css.error}>
          {error}{" "}
          {error.startsWith("草稿") && (
            <button type="button" onClick={() => finish(true)}>
              按当前修订重试
            </button>
          )}
        </small>
      )}
    </>
  );
}
