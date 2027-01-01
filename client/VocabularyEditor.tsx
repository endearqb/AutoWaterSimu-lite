// The project's words on the data sheet: a preset set, then single words over it. Saving changes
// only what the interface reads, never a run input; an empty field falls back to the preset.
import { useId, useRef, useState } from "react";
import clsx from "clsx";
import { Button, Input, SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { presetOf, vocabularyError, vocabularyKeys, vocabularyPresets, wordMax, type WordKey } from "../shared/vocabulary.js";
import cellCss from "./upstream/DataPanel.module.css";
import css from "./CompositeEditor.module.css";

type Graph = { metadata?: { template_source?: string }; ui_state?: { vocabulary?: { preset?: string; words?: Record<string, string> } } };
type Mutate = (operation: Record<string, unknown>, rev?: number) => Promise<boolean | undefined>;
const keys = Object.keys(vocabularyKeys) as WordKey[];

export default function VocabularyEditor({ graph, revision, mutate, disabled }: { graph: Graph; revision: number; mutate: Mutate; disabled?: boolean }) {
  const stored = graph.ui_state?.vocabulary;
  const [preset, setPreset] = useState(presetOf(graph).id);
  const [words, setWords] = useState<Record<string, string>>(() => ({ ...stored?.words }));
  const savingNow=useRef(false);
  const [saving, setSaving] = useState(false);
  const presetId = useId(), errorId = useId();
  const base = vocabularyPresets.find((p) => p.id === preset) ?? vocabularyPresets[0];
  const own = Object.fromEntries(keys.flatMap((k) => (words[k]?.trim() && words[k].trim() !== base.words[k] ? [[k, words[k].trim()]] : [])));
  const next = { ...(preset !== presetOf({ metadata: graph.metadata }).id && { preset }), ...(Object.keys(own).length && { words: own }) };
  const error = vocabularyError(next);
  const changed = JSON.stringify(next) !== JSON.stringify(stored ?? {});
  async function save(op: Record<string, unknown>) {
    if (disabled || savingNow.current) return;
    savingNow.current=true;
    setSaving(true);
    try {
      await mutate({ kind: "set_vocabulary", id: "project", ...op }, revision);
    } finally {
      savingNow.current=false;
      setSaving(false);
    }
  }
  return (
    <form
      className={css.root}
      onSubmit={(e) => {
        e.preventDefault();
        if (!error && changed) void save(next);
      }}
    >
      <SegmentedControl id={presetId} label="预设" value={preset} onChange={setPreset} options={vocabularyPresets.map((p) => ({ value: p.id, label: p.label }))} />
      <table className={clsx(cellCss.table, css.list)} aria-label="界面用词">
        <tbody>
          {keys.map((k) => (
            <tr key={k}>
              <th scope="row">{vocabularyKeys[k].role}</th>
              <td>
                <Input
                  aria-label={vocabularyKeys[k].role}
                  maxLength={wordMax}
                  placeholder={base.words[k]}
                  value={words[k] ?? ""}
                  onChange={(e) => setWords({ ...words, [k]: e.target.value })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error && (
        <p className={css.error} id={errorId} role="alert">
          {error}
        </p>
      )}
      <div className={css.row}>
        <Button size="sm" variant="primary" type="submit" disabled={disabled || saving || !changed || !!error} aria-describedby={error ? errorId : undefined}>
          保存
        </Button>
        {stored && (
          <Button size="sm" variant="ghost" type="button" disabled={disabled || saving} onClick={() => void save({})}>
            恢复模板默认
          </Button>
        )}
      </div>
    </form>
  );
}
