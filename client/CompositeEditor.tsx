// Composite quantities on the data sheet, beside the components: total nitrogen, total COD and
// the like, read from runs in the fate (去向) view. Saving one changes no run input. Units are
// checked as the definition is typed; parameters are resolved against the run when it is read.
import { useId, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { compositeFormula, compositeShapeError, compositesOf, compositeTermMax, planComposite } from "../shared/composites.js";
import { componentBases, compositePresets } from "../shared/composite-presets.js";
import { materialComponents as components } from "../shared/document.js";
import cellCss from "./upstream/DataPanel.module.css";
import css from "./CompositeEditor.module.css";

type Term = { component: string; coefficient: number | string; unit?: string };
export type Composite = { id: string; label: string; unit: string; terms: Term[] };
type Graph = Parameters<typeof components>[0] & { ui_state?: { composites?: Composite[] } };
type Mutate = (operation: Record<string, unknown>, rev?: number) => Promise<boolean | undefined>;
type Draft = { id: string; label: string; unit: string; terms: { component: string; coefficient: string; unit: string }[] };

const toDraft = (c: Composite): Draft => ({ id: c.id, label: c.label, unit: c.unit, terms: c.terms.map((t) => ({ component: t.component, coefficient: String(t.coefficient), unit: t.unit ?? "" })) });
function fromDraft(d: Draft): Composite {
  return {
    id: d.id,
    label: d.label.trim(),
    unit: d.unit.trim(),
    terms: d.terms.map((t) => {
      const text = t.coefficient.trim();
      const coefficient = text !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
      return { component: t.component, coefficient, ...(t.unit.trim() && { unit: t.unit.trim() }) };
    }),
  };
}

/** Problems of one definition against the current components, for the list and the form. */
export function compositeProblems(graph: Graph, c: Composite, authoring = false) {
  const shape = compositeShapeError(c, authoring ? components(graph) : undefined);
  if (shape) return [shape];
  return planComposite(c, { ...componentBases(graph), parameter: () => ({}) }).errors;
}

export default function CompositeEditor({ graph, revision, mutate, disabled }: { graph: Graph; revision: number; mutate: Mutate; disabled?: boolean }) {
  const list = compositesOf(graph) as Composite[];
  const keys: string[] = components(graph);
  const presets = useMemo(() => (compositePresets(graph) as Composite[]).filter((p) => !list.some((c) => c.id === p.id)), [graph, list]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const savingNow=useRef(false);
  const [saving, setSaving] = useState(false);
  const errorId = useId();
  const candidate = draft ? fromDraft(draft) : null;
  const problems = candidate ? compositeProblems(graph, candidate, true) : [];
  const fresh = () => {
    let n = list.length + 1;
    while (list.some((c) => c.id === "q" + n)) n++;
    return { id: "q" + n, label: "", unit: "", terms: [{ component: keys[0] ?? "", coefficient: "1", unit: "" }] };
  };
  const save = async () => {
    if (!candidate || problems.length || disabled || savingNow.current) return;
    savingNow.current=true;
    setSaving(true);
    try {
      const ok = await mutate({ kind: "set_composite", ...candidate }, revision);
      if (ok) setDraft(null);
    } finally {
      savingNow.current=false;
      setSaving(false);
    }
  };
  const setTerm = (i: number, patch: Partial<Draft["terms"][number]>) =>
    draft && setDraft({ ...draft, terms: draft.terms.map((t, j) => (j === i ? { ...t, ...patch } : t)) });

  return (
    <div className={css.root}>
      {list.length > 0 && (
        <table className={clsx(cellCss.table, css.list)} aria-label="合成量">
          <thead>
            <tr>
              <th scope="col">合成量</th>
              <th scope="col">构成</th>
              <th scope="col">单位</th>
              <th scope="col">
                <span className={css.srOnly}>操作</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => {
              const issues = compositeProblems(graph, c);
              return (
                <tr key={c.id} aria-current={draft?.id === c.id || undefined}>
                  <th scope="row">{c.label}</th>
                  <td>
                    <code className={css.formula}>{compositeFormula(c)}</code>
                    {issues.length > 0 && <small className={css.error}>{issues.join("；")}</small>}
                  </td>
                  <td>{c.unit}</td>
                  <td className={css.actions}>
                    <Button size="sm" variant="ghost" disabled={disabled || !!draft} onClick={() => setDraft(toDraft(c))} aria-label={"编辑 " + c.label}>
                      编辑
                    </Button>
                    <Button size="sm" variant="ghost" disabled={disabled || !!draft} onClick={() => void mutate({ kind: "delete_composite", id: c.id }, revision)} aria-label={"删除 " + c.label}>
                      删除
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {draft ? (
        <form
          className={css.form}
          aria-label={list.some((c) => c.id === draft.id) ? "编辑合成量" : "新建合成量"}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(null);
            }
          }}
        >
          <div className={css.head}>
            <label>
              名称
              <Input value={draft.label} maxLength={24} autoFocus onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="例如 总氮 TN" />
            </label>
            <label>
              浓度单位
              <Input value={draft.unit} maxLength={32} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} placeholder="mg N/L" />
            </label>
          </div>
          <table className={clsx(cellCss.table, css.terms)} aria-label="构成项">
            <thead>
              <tr>
                <th scope="col">组分</th>
                <th scope="col">系数</th>
                <th scope="col">系数单位</th>
                <th scope="col">
                  <span className={css.srOnly}>移除</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {draft.terms.map((t, i) => (
                <tr key={i}>
                  <td>
                    <select aria-label={"第 " + (i + 1) + " 项组分"} value={t.component} onChange={(e) => setTerm(i, { component: e.target.value })}>
                      {!keys.includes(t.component) && <option value={t.component}>{t.component}（已删除）</option>}
                      {keys.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <Input aria-label={"第 " + (i + 1) + " 项系数"} value={t.coefficient} onChange={(e) => setTerm(i, { coefficient: e.target.value })} placeholder="1 或参数名" />
                  </td>
                  <td>
                    <Input aria-label={"第 " + (i + 1) + " 项系数单位"} value={t.unit} onChange={(e) => setTerm(i, { unit: e.target.value })} placeholder="无量纲" />
                  </td>
                  <td>
                    <Button size="sm" variant="ghost" type="button" disabled={draft.terms.length < 2} aria-label={"移除第 " + (i + 1) + " 项"}
                      onClick={() => setDraft({ ...draft, terms: draft.terms.filter((_, j) => j !== i) })}>
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={css.row}>
            <Button size="sm" variant="outline" type="button" disabled={draft.terms.length >= compositeTermMax}
              onClick={() => setDraft({ ...draft, terms: [...draft.terms, { component: keys.find((k) => !draft.terms.some((t) => t.component === k)) ?? keys[0], coefficient: "1", unit: "" }] })}>
              添加一项
            </Button>
          </div>
          {candidate && candidate.terms.length > 0 && <code className={css.formula}>= {compositeFormula(candidate)}</code>}
          {problems.length > 0 && (draft.label || draft.unit) && (
            <ul className={css.problems} id={errorId} role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <div className={css.row}>
            <Button size="sm" variant="primary" type="submit" disabled={disabled || saving || problems.length > 0} aria-describedby={problems.length ? errorId : undefined}>
              保存
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setDraft(null)}>
              取消
            </Button>
          </div>
        </form>
      ) : (
        <div className={css.row}>
          {!list.length && <p className={css.empty}>按组分加权求和，在结果的去向图中作为一种物质查看。</p>}
          {presets.map((p) => (
            <Button key={p.id} size="sm" variant="outline" disabled={disabled} title={compositeFormula(p)} onClick={() => setDraft(toDraft(p))}>
              {p.label}
            </Button>
          ))}
          <Button size="sm" variant="outline" disabled={disabled || !keys.length} onClick={() => setDraft(fresh())}>
            自定义合成量
          </Button>
        </div>
      )}
    </div>
  );
}
