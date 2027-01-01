// The upstream node table's revision-aware cell: a field keeps its draft until the host accepts it.
import React, { useId, useRef, useState } from "react";
import css from "./DataPanel.module.css";

type Draft = { text: string; original: string; revision: number };
type Commit<T> = (value: T, revision: number) => Promise<unknown>;
type CellProps = {
  label: string;
  placeholder?: string;
  value: unknown;
  revision: number;
  highlight?: boolean;
  proposed?: boolean;
} & ({ numeric?: false; onCommit: Commit<string> } | { numeric: boolean; onCommit: Commit<string | number | null> });

export function Cell(props: CellProps) {
  const { label, value, revision, numeric = false, highlight = false, proposed = false } = props;
  const [draft, setDraft] = useState<Draft | null>(null),
    cancelled = useRef(false);
  const errorId = useId();
  const busy = useRef(false);
  const [error, setError] = useState<"invalid" | "rejected" | null>(null);
  const [saving, setSaving] = useState(false);
  async function finish(rebase = false) {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      setError(null);
      return;
    }
    // Refocusing an unchanged rejected draft must not silently resubmit on blur.
    if (!draft || busy.current || (error === "rejected" && !rebase)) return;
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
      setError("invalid");
      return;
    }
    const base = rebase ? revision : draft.revision;
    busy.current=true;
    setSaving(true);
    try {
      if (await (props.numeric ? props.onCommit(next, base) : props.onCommit(draft.text, base))) {
        setDraft(null);
        setError(null);
      } else setError("rejected");
    } catch {
      setError("rejected");
    } finally {
      busy.current=false;
      setSaving(false);
    }
  }
  return (
    <>
      <input
        className={css.cell}
        readOnly={saving}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        aria-label={label}
        data-ai-changed={highlight || undefined}
        data-ai-proposed={proposed || undefined}
        title={proposed ? "Agent 建议 · 待确认" : highlight ? "Agent 修改 · 已应用" : undefined}
        value={draft?.text ?? String(value ?? "")}
        placeholder={props.placeholder ?? "未填写"}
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
          setError(null);
          const text = e.currentTarget.value;
          setDraft((d) => ({ ...(d ?? { original: String(value ?? ""), revision }), text }));
        }}
        onBlur={() => void finish()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || busy.current) return;
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            cancelled.current = true;
            e.currentTarget.blur();
          }
        }}
      />
      {error && (
        <small id={errorId} role="alert" className={css.error}>
          {error === "invalid" ? "请输入有限数值" : <>
            {`未能保存草稿，当前值 ${value == null || value === "" ? "未填写" : String(value)}。请核对后重试或按 Esc 放弃。`}{" "}
            <button type="button" disabled={saving} onClick={() => void finish(true)}>
              {"按当前修订重试"}
            </button>
          </>}
        </small>
      )}
    </>
  );
}
