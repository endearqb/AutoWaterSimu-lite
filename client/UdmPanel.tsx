// The reaction model of the selected UDM reactor, edited on the canvas in a sheet along its
// bottom edge. The Petersen matrix is laid out as in the textbook (process rows, variable
// columns, the rate last), with parameters, variable bindings and notes on their own tabs.
// Saving, review and apply keep the host's draft → review → confirm flow.
import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Button, SegmentedTabs, Switch, Tag, type TagTone } from "@deepseek-ai/dsh-client-ui-primitives";
import { renameSymbol, symbolsOf } from "./upstream/expressionEditorUtils";
import UdmFormula, { Tokens } from "./UdmFormula";
import KineticsDefinition, {type ReactionCatalog} from "./KineticsDefinition";
import { useI18n } from "./locales";
import {
  difference,
  coefficient,
  emptyLocal,
  fieldName,
  issueMessage,
  reactorState,
  rowSum,
  signOf,
  tabOf,
  type Candidate,
  type Change,
  type Tone,
  type UdmEditor,
  type UdmLocal,
  type UdmWorkspace,
} from "./udmModel";
import glass from "./liquidGlass.module.css";
import css from "./UdmPanel.module.css";

type Tab = "matrix" | "params" | "vars" | "about";
type Act = (op: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean | undefined>;
const UNITS = ["1/h", "1/d", "mg/L", "mg/L/h", "mg/L/d", "1", "h"];
const TONES: Record<Tone, TagTone> = { ok: "success", warn: "warning", err: "danger", info: "info", todo: "outline" };
const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6);

/** A number field that keeps what is typed (such as "-" or "0.") until it parses. */
function NumberInput({
  value,
  onChange,
  blankZero = false,
  ...rest
}: {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  blankZero?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState<string | null>(null);
  const shown = value == null || (blankZero && value === 0) ? "" : String(value);
  const bad = text !== null && text.trim() !== "" && !Number.isFinite(Number(text));
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={text ?? shown}
      aria-invalid={bad || rest["aria-invalid"] || undefined}
      onFocus={(e) => {
        setText(shown);
        e.currentTarget.select();
      }}
      onBlur={() => setText(null)}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        if (t.trim() === "") onChange(null);
        else if (Number.isFinite(Number(t))) onChange(Number(t));
      }}
    />
  );
}

function show(value: unknown, field = "") {
  if (value == null) return field.endsWith(".override") ? "沿用定义值" : "未填写";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function ChangeList({ lines, c }: { lines: Change[]; c: Candidate }) {
  return (
    <ul className={css.changes}>
      {lines.map((d) => (
        <li key={d.field}>
          <span>{fieldName(d.field, c)}</span>
          <b data-mono={d.field.endsWith("rate_expr") || undefined}>
            {d.old !== undefined && (
              <>
                <s>{show(d.old, d.field)}</s> →{" "}
              </>
            )}
            {show(d.value, d.field)}
          </b>
        </li>
      ))}
    </ul>
  );
}

/** The candidate's matrix, read-only, with each change against the applied model marked. */
function ReviewMatrix({ before, after }: { before: Candidate | null | undefined; after: Candidate }) {
  const names = after.components.map((v) => v.name),
    params = [...after.parameters.map(p => p.name), ...(after.definitions ?? []).map(d => d.name)];
  const gone = before?.processes.filter((q) => !after.processes.some((p) => p.name === q.name)) ?? [];
  return (
    <div className={css.scroll}>
      <table className={css.matrix} aria-label="待应用的 Petersen 矩阵">
        <thead>
          <tr>
            <th scope="col" className={css.proc}>过程</th>
            {after.components.map((v, j) => (
              <th key={j} scope="col" className={css.var}>
                <b>{v.name}</b>
                <small>{v.canonical}</small>
              </th>
            ))}
            <th scope="col" className={css.sum}>{after.schema_version ? "速率单位" : "Σ"}</th>
            <th scope="col" className={css.rate}>速率 ρ</th>
          </tr>
        </thead>
        <tbody>
          {after.processes.map((p, i) => {
            const q = before?.processes.find((x) => x.name === p.name);
            const sum = rowSum(p);
            return (
              <tr key={i} data-change={before && !q ? "new" : undefined}>
                <th scope="row" className={css.proc}>{p.name}</th>
                {after.components.map((v, j) => {
                  const now = coefficient(p,v.name), was = coefficient(q,v.name),
                    changed = !!q && String(now) !== String(was);
                  return (
                    <td key={j} className={css.coef} data-sign={signOf(now)} data-change={changed ? "edit" : undefined}>
                      {changed && <s>{String(was)}</s>}
                      {now ? String(now) : ""}
                    </td>
                  );
                })}
                <td className={css.sum} data-ok={(after.conserve_mass && sum === 0) || undefined}>
                  {after.schema_version ? p.rate_unit : sum === 0 ? (after.conserve_mass ? "✓" : "0") : fmt(sum)}
                </td>
                <td className={css.rate} data-change={q && q.rate_expr !== p.rate_expr ? "edit" : undefined}>
                  {q && q.rate_expr !== p.rate_expr && <s className={css.mono}>{q.rate_expr}</s>}
                  <span className={css.mono}>
                    <Tokens expr={p.rate_expr} components={names} parameters={params} />
                  </span>
                </td>
              </tr>
            );
          })}
          {gone.map((q) => (
            <tr key={"gone-" + q.name} data-change="gone">
              <th scope="row" className={css.proc}>{q.name}</th>
              <td colSpan={after.components.length + 2}>删除</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function UdmPanel({
  editor,
  catalog,
  peers,
  zones,
  generation,
  model,
  local,
  setLocal,
  act,
  pending,
  preflight,
  onClose,
  onHeight,
  nodeField,
  volume,
  volumeMode,
  initial,
  unitOf,
  onProjectUnit,
}: {
  editor: UdmEditor;
  catalog: ReactionCatalog;
  peers: UdmEditor[];
  zones: import("./canvasGraph").Zone[];
  generation:number;
  model: { project_id: string; revision: number; udm_workspace?: UdmWorkspace };
  local: UdmLocal;
  setLocal: (update: (prev: UdmLocal) => UdmLocal) => void;
  act: Act;
  pending: boolean;
  preflight: () => void;
  onClose: () => void;
  /** Height the sheet takes from the bottom of the canvas, so the selection stays above it. */
  onHeight: (height: number) => void;
  /** A revision-checked field of the reactor node itself (volume, initial concentration). */
  nodeField: (field: string, value: unknown, label: string, component?: string) => ReactNode;
  volume: unknown;
  volumeMode: ReactNode;
  initial: (key: string) => unknown;
  unitOf: (key: string) => string;
  onProjectUnit: (key: string, message: string) => void;
}) {
  const s = reactorState(editor, local, model);
  const c = s.candidate;
  const label = editor.node_label || editor.node_id;
  const { t } = useI18n();
  const panelTitle = <small>{t("udm.panel.title")}</small>;
  const [tab, setTab] = useState<Tab>("matrix");
  const savingNow=useRef(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const validation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; validation.current?.abort(); };
  }, []);
  async function validate(op: string, data: Record<string, unknown>) {
    if (!mounted.current) return;
    const controller = validation.current = new AbortController();
    setChecking(true);
    try {
      return await act(op, data, controller.signal);
    } finally {
      validation.current = null;
      if (mounted.current) setChecking(false);
    }
  }
  const [issueAt, setIssueAt] = useState(0);
  const [focusTarget, requestFocus] = useState<string | null>(null);
  const [scope, setScope] = useState("");
  const [overrides, setOverrides] = useState<Record<string,string>>({});
  const [otherNodes, chooseNodes] = useState<string[]>([]);
  const [formula, setFormula] = useState<{ row: number; anchor: HTMLElement } | null>(null);
  const root = useRef<HTMLElement>(null);
  const reportHeight = useRef(onHeight);
  reportHeight.current = onHeight;
  const locked = pending || saving;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => reportHeight.current(el.offsetHeight));
    ro.observe(el);
    return () => {
      ro.disconnect();
      reportHeight.current(0);
    };
  }, []);
  const base = {
    model_id: model.project_id,
    expected_revision: model.revision,
    node_id: editor.node_id,
    expected_draft_revision: s.revision,
  };
  function focusField(field: string) {
    setTab(tabOf(field));
    requestFocus(field);
  }
  useLayoutEffect(() => {
    if (!focusTarget || tab !== tabOf(focusTarget)) return;
    const fields = [...(root.current?.querySelectorAll<HTMLElement>("[data-field]") ?? [])];
    const el = fields.find(e => e.dataset.field === focusTarget) ?? fields.find(e => e.dataset.field?.startsWith(focusTarget + "."));
    const details = el?.closest("details");
    if (details) details.open = true;
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    el?.focus({ preventScroll: true });
    requestFocus(null);
  }, [focusTarget, tab]);
  // A new review result opens on its first issue.
  useEffect(() => {
    setIssueAt(0);
    if (s.issues.length) focusField(s.issues[0].field);
  }, [s.review?.digest]);
  if (editor.error || !c)
    return (
      <section ref={root} data-dsh-control data-udm-sheet className={clsx(glass.sheet, css.sheet)} aria-label={label + " 反应模型"}>
        <div className={css.head}>
          <div className={css.title}>
            <strong>{label}</strong>
            {panelTitle}
          </div>
          {checking && <Button variant="outline" size="sm" onClick={() => validation.current?.abort()}>取消校验</Button>}
        <CloseButton onClose={onClose} />
        </div>
        <p role="alert" className={css.notice}>{editor.error || "此单元没有可编辑的反应模型"}</p>
      </section>
    );
  const candidate: Candidate = c;
  const showLocalUnits = candidate.schema_version ||
    [candidate, s.server].some(d => d?.components.some(v => v.unit !== "mg/L"));
  const names = candidate.components.map((v) => v.name),
    params = candidate.parameters.map((p) => p.name),
    intermediates = (candidate.definitions ?? []).map(d => d.name);
  const eligible = peers.filter(e => e.node_id !== editor.node_id && e.draft &&
    !e.draft.needs_recheck && e.draft.review && !e.draft.review.issues.length &&
    e.draft.review.definition_hash === s.review?.definition_hash);
  const selected = eligible.filter(e => otherNodes.includes(e.node_id));
  const issueOf = (field: string) => s.issues.find((e) => e.field === field);
  const invalid = (field: string) => {
    const e = issueOf(field);
    return e ? { "aria-invalid": true as const, title: issueMessage(e) } : {};
  };

  function update(edit: (next: Candidate) => void) {
    const next = structuredClone(candidate);
    edit(next);
    setLocal((prev) => ({
      ...prev,
      candidate: next,
      origin: prev.candidate ? prev.origin : { draft: s.revision, project: model.revision },
    }));
  }
  function changeRow<G extends "components" | "parameters" | "processes">(group: G, i: number, field: string, value: unknown) {
    update((next) => {
      const row = next[group][i] as Record<string, unknown>,
        old = row[field];
      row[field] = value;
      const id = /^[A-Za-z_][A-Za-z0-9_]*$/;
      // Renaming a variable or parameter carries the new symbol into rates and the matrix.
      if (
        field === "name" &&
        group !== "processes" &&
        typeof old === "string" &&
        typeof value === "string" &&
        id.test(old) &&
        id.test(value) &&
        ![...next.parameters, ...next.components].some((other) => other !== row && other.name === value)
      )
      {
        for (const def of next.definitions ?? []) def.expr = renameSymbol(def.expr, old, value);
        for (const pr of next.processes) {
          pr.rate_expr = renameSymbol(pr.rate_expr, old, value);
          if (pr.stoich_expr) for (const [k,v] of Object.entries(pr.stoich_expr))
            pr.stoich_expr[k] = renameSymbol(String(v), old, value);
          const cells = pr.stoich_expr ?? pr.stoich;
          if (group === "components" && cells && Object.hasOwn(cells, old)) {
            cells[value] = cells[old];
            if (value !== old) delete cells[old];
          }
        }
      }
    });
  }
  function remove(group: "components" | "parameters" | "processes", i: number) {
    update((next) => {
      const [removed] = next[group].splice(i, 1);
      if (group === "components") for (const row of next.processes) {
        if (row.stoich) delete row.stoich[removed.name];
        if (row.stoich_expr) delete row.stoich_expr[removed.name];
      }
    });
  }
  function addRow(group: "processes" | "parameters") {
    const taken = new Set(candidate[group].map((r) => r.name));
    let n = candidate[group].length + 1;
    const stem = group === "processes" ? "过程" : "p";
    while (taken.has(stem + n)) n++;
    update((next) =>
      group === "processes"
        ? next.processes.push({ name: stem + n, rate_expr: "", ...(next.schema_version ? {rate_unit:"", stoich_expr:{}} : {stoich:{}}) })
        : next.parameters.push({ name: stem + n, unit: "1/h", default_value: null, source: "" }),
    );
    focusField(group + "." + candidate[group].length + ".name");
  }
  const free = (editor.keys ?? []).filter((k) => !candidate.components.some((v) => v.canonical === k));

  async function save(check = false) {
    if (locked || s.conflicted || savingNow.current) return;
    savingNow.current=true;
    setLocal((prev) => ({ ...prev, reviewRevision: null }));
    setSaving(true);
    try {
      let current = base;
      if (s.dirty || !s.draft || s.stale || s.applied) {
        if (!(await act("udm-save", { ...base, candidate, rebase: s.stale || s.applied }))) return;
        setLocal((prev) => ({ ...prev, candidate: null, origin: null }));
        current = { ...base, expected_draft_revision: s.revision + 1 };
      }
      if (check && (await validate("udm-preview", current)))
        setLocal((prev) => ({ ...prev, reviewRevision: current.expected_draft_revision }));
    } finally {
      savingNow.current=false;
      setSaving(false);
    }
  }
  async function discard() {
    if (s.draft && !s.applied && !(await act("udm-discard", base))) return;
    setLocal(() => emptyLocal);
  }
  const canDiscard = s.dirty || (!!s.draft && !s.applied);
  const changes = s.reviewing ? difference(editor.applied ?? null, candidate) : [];
  const agentCandidate = s.draft?.agent_candidate ?? (s.draft?.author === "agent" ? s.draft.candidate : null);
  const agentChanges = s.reviewing && agentCandidate ? difference(agentCandidate, candidate) : [];
  const issue = s.issues.length ? s.issues[issueAt % s.issues.length] : null;

  const tabs = [
    { value: "matrix" as Tab, label: <>矩阵 <small className={css.count}>{candidate.processes.length}×{candidate.components.length}</small></> },
    { value: "params" as Tab, label: <>参数 <small className={css.count}>{candidate.parameters.length}</small></> },
    { value: "vars" as Tab, label: <>变量 <small className={css.count}>{candidate.components.length}</small></> },
    { value: "about" as Tab, label: "说明" },
  ].map((t) => ({ ...t, id: "aw-udm-tab-" + t.value, panelId: "aw-udm-panel" })) as [
    { value: Tab; label: ReactNode; id: string; panelId: string },
    ...{ value: Tab; label: ReactNode; id: string; panelId: string }[],
  ];

  function onCoefKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || e.currentTarget.readOnly) return;
    if (!["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
    const { row, col } = e.currentTarget.dataset;
    const next = root.current?.querySelector<HTMLInputElement>(
      `input[data-row="${Number(row) + (e.key === "ArrowUp" ? -1 : 1)}"][data-col="${col}"]`,
    );
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }

  const matrix = (
    <>
      <KineticsDefinition candidate={candidate} catalog={catalog} disabled={locked} update={update}
        onLoad={next => setLocal(prev => ({...prev, candidate:next, origin:prev.origin ?? {draft:s.revision, project:model.revision}}))} />
      <div className={css.scroll}>
        <table className={css.matrix} aria-label="Petersen 矩阵">
          <thead>
            <tr>
              <th scope="col" className={css.proc}>过程</th>
              {candidate.components.map((v, j) => (
                <th key={j} scope="col" className={css.var}>
                  <b>{v.name || "?"}</b>
                  <small>{[v.canonical || "未绑定", v.basis].filter(Boolean).join(" · ")}</small>
                </th>
              ))}
              <th scope="col" className={css.sum}>{candidate.schema_version ? "速率单位" : "Σ"}</th>
              <th scope="col" className={css.rate}>
                速率 ρ {!candidate.schema_version && <small>mg/L/h</small>}
              </th>
              <th scope="col" className={css.tool}>
                <span className={css.hidden}>删除</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {candidate.processes.length ? (
              candidate.processes.map((row, i) => {
                const name = row.name || "过程 " + (i + 1);
                const sum = rowSum(row);
                const sumIssue = issueOf("processes." + i + ".stoich");
                return (
                  <tr key={i}>
                    <td className={css.proc}>
                      <input
                        data-field={"processes." + i + ".name"}
                        aria-label={"过程名称 " + (i + 1)}
                        value={row.name}
                        readOnly={locked}
                        onChange={(e) => changeRow("processes", i, "name", e.target.value)}
                        {...invalid("processes." + i + ".name")}
                      />
                    </td>
                    {candidate.components.map((v, j) => (
                      <td key={j} className={css.coef} data-sign={signOf(coefficient(row,v.name))}>
                        {row.stoich_expr ? <input data-field={`processes.${i}.stoich_expr.${v.name}`} data-row={i} data-col={j}
                          aria-label={name + " / " + v.name} placeholder="0" readOnly={locked} value={row.stoich_expr[v.name] ?? ""}
                          onKeyDown={onCoefKey} {...invalid(`processes.${i}.stoich_expr.${v.name}`)}
                          onChange={e => update(next => { const cells = next.processes[i].stoich_expr!;
                            if (e.target.value.trim()) cells[v.name] = e.target.value; else delete cells[v.name]; })} /> : <NumberInput
                          data-field={"processes." + i + ".stoich." + v.name}
                          data-row={i}
                          data-col={j}
                          aria-label={name + " / " + v.name}
                          placeholder="0"
                          blankZero
                          readOnly={locked}
                          value={row.stoich?.[v.name]}
                          onChange={(n) => update((next) => (next.processes[i].stoich![v.name] = n ?? 0))}
                          onKeyDown={onCoefKey}
                          {...invalid("processes." + i + ".stoich." + v.name)}
                        />}
                      </td>
                    ))}
                    <td
                      className={css.sum}
                      data-field={"processes." + i + ".stoich"}
                      tabIndex={-1}
                      data-ok={(candidate.conserve_mass && sum === 0) || undefined}
                      data-off={(candidate.conserve_mass && sum !== 0) || undefined}
                      aria-invalid={!!sumIssue || undefined}
                      title={sumIssue ? issueMessage(sumIssue) : undefined}
                    >
                      {candidate.schema_version ? <input data-field={`processes.${i}.rate_unit`} aria-label={"速率单位 " + name}
                        value={row.rate_unit ?? ""} readOnly={locked} onChange={e => changeRow("processes",i,"rate_unit",e.target.value)}/> :
                        sum === 0 ? (candidate.conserve_mass ? "✓" : "0") : fmt(sum)}
                    </td>
                    <td className={css.rate}>
                      <button
                        type="button"
                        className={clsx(css.rateCell, css.mono)}
                        data-field={"processes." + i + ".rate_expr"}
                        aria-label={"速率 " + name + (row.rate_expr ? " = " + row.rate_expr : "")}
                        aria-haspopup="dialog"
                        disabled={locked}
                        onClick={(e) => setFormula({ row: i, anchor: e.currentTarget })}
                        {...invalid("processes." + i + ".rate_expr")}
                      >
                        {row.rate_expr ? (
                          <Tokens expr={row.rate_expr} components={names} parameters={[...params,...intermediates]} />
                        ) : (
                          <span className={css.placeholder}>填写速率</span>
                        )}
                      </button>
                    </td>
                    <td className={css.tool}>
                      <button type="button" className={css.remove} aria-label={"删除过程 " + name} disabled={locked} onClick={() => remove("processes", i)}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={candidate.components.length + 4} className={css.empty}>
                  还没有过程
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className={css.foot}>
        <button type="button" className={css.add} disabled={locked} onClick={() => addRow("processes")}>
          ＋ 过程
        </button>
        {!candidate.schema_version && <span className={css.toggle} data-field="conserve_mass">
          <Switch
            checked={!!candidate.conserve_mass}
            disabled={locked}
            label="各过程按同一质量基准守恒"
            onChange={(v) => update((next) => (next.conserve_mass = v))}
          />
          <span aria-hidden="true">各过程按同一质量基准守恒（Σ = 0）</span>
        </span>}
      </div>
    </>
  );

  const matchingIds = Object.entries(model.udm_workspace?.bindings ?? {}).filter(([, b]) =>
    s.active && b.model_id === s.active.model_id && b.version === s.active.version && b.hash === s.active.hash).map(([id]) => id);
  const targetZones = zones.filter(z => z.node_ids.some(id => matchingIds.includes(id)));
  const scopeCount = scope ? targetZones.find(z => z.id === scope)?.node_ids.filter(id => matchingIds.includes(id)).length ?? 0 : matchingIds.length;
  const chosen = Object.entries(overrides);
  const parameters = (
    <>
      {editor.applied && !!editor.applied.parameters.length && <details className={css.batch}>
        <summary>批量覆盖同版本参数</summary>
        <label>反应池范围 <select value={scope} onChange={e => setScope(e.target.value)}>
          <option value="">全部同版本反应池</option>
          {targetZones.map(z => <option key={z.id} value={z.id}>{z.label}</option>)}
        </select> · {scopeCount} 个池</label>
        {editor.applied.parameters.map(p => <div key={p.name}>
          <label><input type="checkbox" checked={Object.hasOwn(overrides,p.name)} onChange={e => {
            const next = {...overrides};
            if (e.target.checked) next[p.name] = String(p.override ?? p.default_value ?? "");
            else delete next[p.name];
            setOverrides(next);
          }} /> {p.name} · {p.unit}</label>
          {Object.hasOwn(overrides,p.name) && <input aria-label={"批量覆盖 " + p.name} value={overrides[p.name]}
            placeholder="留空恢复定义值" inputMode="decimal" onChange={e => setOverrides({...overrides,[p.name]:e.target.value})}/>}
        </div>)}
        <Button size="sm" disabled={locked || s.dirty || !scopeCount || !chosen.length ||
          chosen.some(([,v]) => !Number.isFinite(Number(v)))} onClick={async () => {
            const values = Object.fromEntries(chosen.map(([k,v]) => [k,v.trim() ? Number(v) : null]));
            if (await validate("udm-override-preview", {model_id:model.project_id, expected_revision:model.revision,
              expected_generation:generation, node_id:editor.node_id, ...(scope && {zone_id:scope}), overrides:values})) onClose();
          }}>预览批量覆盖</Button>
      </details>}
      <div className={css.scroll}>
        <table className={clsx(css.grid, css.fit, candidate.schema_version && css.quantities)} aria-label="动力学参数">
          <thead>
            <tr>
              <th scope="col">符号</th>
              <th scope="col">定义值</th>
              <th scope="col">单位</th>
              <th scope="col">本池覆盖</th>
              <th scope="col">来源</th>
              <th scope="col">用于</th>
              <th scope="col" className={css.tool}>
                <span className={css.hidden}>删除</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {candidate.parameters.length ? (
              candidate.parameters.map((p, i) => {
                const used = [...(candidate.definitions ?? []).filter(d => symbolsOf(d.expr).has(p.name)).map(d => d.name),
                  ...candidate.processes.filter(r => [r.rate_expr,...Object.values(r.stoich_expr ?? {}).map(String)]
                    .some(expr => symbolsOf(expr).has(p.name))).map(r => r.name)];
                const f = "parameters." + i + ".";
                return (
                  <tr key={i}>
                    <td className={css.symbol}>
                      <input className={css.mono} data-field={f + "name"} aria-label={"参数符号 " + (i + 1)} value={p.name} readOnly={locked}
                        onChange={(e) => changeRow("parameters", i, "name", e.target.value)} {...invalid(f + "name")} />
                    </td>
                    <td className={css.value}>
                      <NumberInput data-field={f + "default_value"} aria-label={"定义值 " + p.name} placeholder="待填写" readOnly={locked}
                        value={p.default_value} onChange={(n) => changeRow("parameters", i, "default_value", n)} {...invalid(f + "default_value")} />
                    </td>
                    <td className={css.unit}>
                      {candidate.schema_version ? <input data-field={f + "unit"} aria-label={"单位 " + p.name} value={p.unit} readOnly={locked}
                        onChange={e => changeRow("parameters",i,"unit",e.target.value)} {...invalid(f+"unit")} /> :
                      <select data-field={f + "unit"} aria-label={"单位 " + p.name} value={p.unit} disabled={locked}
                        onChange={(e) => changeRow("parameters", i, "unit", e.target.value)} {...invalid(f + "unit")}>
                        {[...new Set([p.unit, ...UNITS])].map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>}
                    </td>
                    <td className={css.value}>
                      <NumberInput data-field={f + "override"} aria-label={"本池覆盖 " + p.name} placeholder="—" readOnly={locked}
                        value={p.override} onChange={(n) => changeRow("parameters", i, "override", n)} {...invalid(f + "override")} />
                    </td>
                    <td>
                      <input data-field={f + "source"} aria-label={"来源 " + p.name} value={p.source} readOnly={locked}
                        onChange={(e) => changeRow("parameters", i, "source", e.target.value)} {...invalid(f + "source")} />
                    </td>
                    <td>
                      <span className={css.used}>
                        {used.length ? used.map((n) => <span key={n}>{n}</span>) : <span data-unused>未使用</span>}
                      </span>
                    </td>
                    <td className={css.tool}>
                      <button type="button" className={css.remove} aria-label={"删除参数 " + p.name} disabled={locked} onClick={() => remove("parameters", i)}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={7} className={css.empty}>还没有参数</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className={css.foot}>
        <button type="button" className={css.add} disabled={locked} onClick={() => addRow("parameters")}>
          ＋ 参数
        </button>
      </div>
    </>
  );

  const variables = (
    <>
      <label className={css.inline}>
        初始容积 <small>m³</small>
        {nodeField("volume", volume, "容积 " + label)}
      </label>
      {volumeMode && <label className={css.inline}>容积模式 {volumeMode}</label>}
      <div className={css.scroll}>
        <table className={clsx(css.grid, css.fit)} aria-label="变量与项目组分">
          <thead>
            <tr>
              <th scope="col">局部符号</th>
              <th scope="col">项目组分</th>
              <th scope="col">计量基准</th>
              {showLocalUnits && <th scope="col">局部单位</th>}
              <th scope="col">初值</th>
              <th scope="col" className={css.tool}>
                <span className={css.hidden}>删除</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {candidate.components.map((v, i) => {
              const f = "components." + i + ".";
              const projectIssue = issueOf(f + "project_unit");
              return (
                <tr key={i}>
                  <td className={css.symbol}>
                    <input className={css.mono} data-field={f + "name"} aria-label={"局部符号 " + (i + 1)} value={v.name} readOnly={locked}
                      onChange={(e) => changeRow("components", i, "name", e.target.value)} {...invalid(f + "name")} />
                  </td>
                  <td className={css.unit}>
                    <select data-field={f + "canonical"} aria-label={"项目组分 " + v.name} value={v.canonical} disabled={locked}
                      onChange={(e) => changeRow("components", i, "canonical", e.target.value)} {...invalid(f + "canonical")}>
                      <option value="">选择</option>
                      {(editor.keys ?? []).map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input data-field={f + "basis"} aria-label={"计量基准 " + v.name} placeholder="如 COD" value={v.basis} readOnly={locked}
                      onChange={(e) => changeRow("components", i, "basis", e.target.value)} {...invalid(f + "basis")} />
                  </td>
                  {showLocalUnits && <td><input data-field={f+"unit"} aria-label={"局部单位 "+v.name} value={v.unit}
                    readOnly={locked} onChange={e => changeRow("components",i,"unit",e.target.value)} {...invalid(f+"unit")} /></td>}
                  <td>
                    {v.canonical ? (
                      <span className={css.initial}>
                        {nodeField("concentration", initial(v.canonical), "初值 " + label + " " + v.canonical, v.canonical)}
                        {projectIssue ? (
                          <button type="button" className={css.projectUnit} data-field={projectIssue.field}
                            aria-label={"查看项目组分 " + v.canonical + " 的单位"} {...invalid(projectIssue.field)}
                            onClick={() => onProjectUnit(v.canonical, issueMessage(projectIssue))}>
                            {unitOf(v.canonical) || "未指定"} ›
                          </button>
                        ) : <small>{unitOf(v.canonical)}</small>}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={css.tool}>
                    <button type="button" className={css.remove} aria-label={"删除变量 " + v.name} disabled={locked} onClick={() => remove("components", i)}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={css.foot}>
        {free.length > 0 && (
          <button type="button" className={css.add} disabled={locked}
            onClick={() => update((next) => next.components.push({ name: free[0], canonical: free[0], unit: unitOf(free[0]) || "mg/L", basis: "" }))}>
            ＋ 变量
          </button>
        )}
      </div>
    </>
  );

  const versions = (model.udm_workspace?.versions ?? []).filter((v) => v.model_id === s.active?.model_id).sort((a, b) => b.version - a.version);
  const about = (
    <div className={css.about}>
      <div>
        <label className={css.field}>
          模型名称
          <input data-field="name" value={candidate.name} readOnly={locked} onChange={(e) => update((n) => (n.name = e.target.value))} {...invalid("name")} />
        </label>
        <label className={css.field}>
          业务机理与假设
          <textarea data-field="description" rows={4} value={candidate.description || ""} readOnly={locked}
            onChange={(e) => update((n) => (n.description = e.target.value))} />
        </label>
      </div>
      <div>
        <h4 className={css.subhead}>版本</h4>
        <ul className={css.versions}>
          {versions.length ? (
            versions.map((v) => (
              <li key={v.version}>
                <span>
                  v{v.version}
                  {v.version === s.active?.version && " · 生效中"}
                </span>
                <small>
                  {v.definition.processes.length} 个过程 · <code>{v.hash.replace("sha256:", "").slice(0, 8)}</code>
                </small>
              </li>
            ))
          ) : (
            <li>
              <small>尚未应用</small>
            </li>
          )}
        </ul>
      </div>
    </div>
  );

  return (
    <section
      ref={root}
      data-dsh-control
      data-udm-sheet
      className={clsx(glass.sheet, css.sheet)}
      aria-label={label + " 反应模型"}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !formula && !(e.target as HTMLElement).closest("input, textarea, select")) onClose();
      }}
    >
      <div className={css.head}>
        <div className={css.title}>
          <strong>
            {label} · {candidate.name || "未命名模型"}
          </strong>
          {panelTitle}
          <Tag tone={TONES[s.status.tone]}>{s.status.label}</Tag>
          {s.active && !s.ready && <small>运行采用 v{s.active.version}</small>}
          {s.reviewing && (
            <small>
              项目修订 {model.revision} · 草稿 {s.revision}
            </small>
          )}
        </div>
        {s.reviewing ? (
          <span className={css.reviewCount}>变更 {changes.length}</span>
        ) : (
          <SegmentedTabs<Tab> size="sm" className={css.tabs} label="反应模型内容" value={tab} onChange={setTab} items={tabs} />
        )}
        <div className={css.actions}>
          {s.reviewing ? (
            <>
              <Button variant="outline" size="sm" disabled={locked} onClick={() => setLocal((prev) => ({ ...prev, reviewRevision: null }))}>
                返回修改
              </Button>
              <Button variant="outline" size="sm" disabled={locked} onClick={discard}>
                {s.active ? "恢复 v"+s.active.version+" 绑定版草稿" : "放弃草稿改动"}
              </Button>
              <Button variant="primary" size="sm" disabled={locked || (!changes.length && !selected.length)}
                onClick={() => selected.length ? act("udm-bind-preview",{model_id:base.model_id,expected_revision:model.revision,
                  expected_generation:generation,targets:[editor,...selected].map(e => ({node_id:e.node_id,expected_draft_revision:e.draft?.revision}))}) :
                  act("udm-apply", { ...base, digest: s.review?.digest })}>
                {selected.length ? "预览绑定 " + (selected.length+1) + " 个池" : "确认应用到 " + label}
              </Button>
            </>
          ) : s.ready ? (
            <Button variant="primary" size="sm" aria-label="预检运行" onClick={preflight}>
              预检运行{s.active && " · v"+s.active.version}
            </Button>
          ) : (
            <>
              {issue && (
                <button type="button" className={css.issue} title={issueMessage(issue)}
                  onClick={() => {
                    const next = (issueAt + 1) % s.issues.length;
                    setIssueAt(next);
                    focusField(s.issues[next].field);
                  }}>
                  {(issueAt % s.issues.length) + 1}/{s.issues.length} · {issue.field.endsWith(".project_unit") ? "" : fieldName(issue.field, candidate) + "："}{issueMessage(issue)} ›
                </button>
              )}
              {canDiscard && (
                <Button variant="ghost" size="sm" disabled={locked} onClick={discard}>
                  {s.active ? "恢复 v"+s.active.version+" 绑定版草稿" : "放弃草稿改动"}
                </Button>
              )}
              <Button variant="outline" size="sm" disabled={locked || s.conflicted || (!s.dirty && !!s.draft && !s.stale)} onClick={() => save(false)}>
                {s.stale ? "重核并保存" : "保存草稿"}
              </Button>
              <Button variant="primary" size="sm" disabled={locked || s.conflicted || !!s.stale} onClick={() => save(true)}>
                校验并审阅
              </Button>
            </>
          )}
        </div>
        {checking && <Button variant="outline" size="sm" onClick={() => validation.current?.abort()}>取消校验</Button>}
        <CloseButton onClose={onClose} />
      </div>
      {s.conflicted && (
        <p role="alert" className={css.notice}>
          编辑期间项目或草稿已变化。
          <Button variant="outline" size="sm" onClick={() => setLocal(() => emptyLocal)}>
            载入最新草稿
          </Button>
        </p>
      )}
      {s.stale && !s.conflicted && s.draft && (
        <div role="alert" className={css.notice}>
          本池反应依赖在保存后已变化，核对后重新校验。
          {!!s.draft.dependency_changes?.length && <details><summary>查看依赖差异</summary>
            {s.draft.dependency_changes.map(d => <span key={d.field}>{d.field} · {JSON.stringify(d.before)} → {JSON.stringify(d.after)} </span>)}
          </details>}
        </div>
      )}
      <div className={css.dock}>
      <div className={css.body} id="aw-udm-panel" role={s.reviewing ? undefined : "tabpanel"} aria-labelledby={s.reviewing ? undefined : "aw-udm-tab-" + tab}>
        {s.reviewing ? (
          <>
            <ReviewMatrix before={editor.applied} after={candidate} />
            {candidate.schema_version && <details className={css.kinetics}><summary>时间换算与中间量</summary>
              <p>{candidate.time_conversion === "compile_to_hours" ? "日制参数在编译时换算到小时" : "速率或中间量使用原始日制参数换算"}</p>
              {candidate.definitions?.map(d => <p key={d.name}><code>{d.name} = {d.expr}</code> · {d.unit}</p>)}
            </details>}
            {!!eligible.length && <fieldset className={css.definitionTools}><legend>同时绑定已校验的反应池</legend>
              {eligible.map(e => <label key={e.node_id}><input type="checkbox" checked={otherNodes.includes(e.node_id)}
                onChange={v => chooseNodes(v.target.checked ? [...otherNodes,e.node_id] : otherNodes.filter(id => id !== e.node_id))}/>
                {e.node_label || e.node_id}</label>)}</fieldset>}
            {editor.applied ? (
              <ChangeList lines={changes} c={candidate} />
            ) : (
              <ul className={css.changes}>
                {candidate.parameters.map((p) => (
                  <li key={p.name}>
                    <span>{p.name}</span>
                    <b>
                      {show(p.override ?? p.default_value)} {p.unit}
                      {p.source && " · " + p.source}
                    </b>
                  </li>
                ))}
              </ul>
            )}
            {agentChanges.length > 0 && (
              <details className={css.agent} open>
                <summary>与 Agent 建议的差异 {agentChanges.length} 项</summary>
                <ChangeList lines={agentChanges} c={candidate} />
              </details>
            )}
          </>
        ) : (
          { matrix, params: parameters, vars: variables, about }[tab]
        )}
      </div>
      </div>
      {formula && root.current && candidate.processes[formula.row] && (
        <UdmFormula
          anchor={formula.anchor}
          sheet={root.current}
          process={candidate.processes[formula.row].name || "过程 " + (formula.row + 1)}
          rateUnit={candidate.schema_version ? candidate.processes[formula.row].rate_unit ?? "" : "mg/L/h"}
          singleBasis={!candidate.schema_version}
          value={candidate.processes[formula.row].rate_expr}
          components={names}
          parameters={params}
          intermediates={intermediates}
          onClose={() => setFormula(null)}
          onSave={(value) => {
            if (value !== candidate.processes[formula.row].rate_expr) changeRow("processes", formula.row, "rate_expr", value);
            setFormula(null);
          }}
        />
      )}
    </section>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className={css.close} aria-label="关闭反应模型" onClick={onClose}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
}
