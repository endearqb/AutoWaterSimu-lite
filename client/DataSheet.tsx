// Process data for the whole diagram, docked along the bottom of the canvas: nodes, edges and
// components as spreadsheets. A row and the canvas share one selection.
import React, { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { SegmentedTabs } from "@deepseek-ai/dsh-client-ui-primitives";
import { Cell } from "./upstream/DataPanel";
import cellCss from "./upstream/DataPanel.module.css";
import { classLabel, type ComponentField } from "./componentField";
import { componentFields, componentMeasures, componentUnit, components, missingInitials, ownValue } from "../shared/document.js";
import { reportingBasis } from "../shared/udm-units.js";
import MissingInitials from "./MissingInitials";
import HydraulicInputs from "./HydraulicInputs";
import TransferAuthoring from "./TransferAuthoring";
import type { Definition } from "./TransferEditor";
import type { TransferDisplay } from "./canvasGraph";
import ComponentInputs, { type InputEntry } from "./ComponentInputs";
import CompositeEditor from "./CompositeEditor";
import VocabularyEditor from "./VocabularyEditor";
import { type CanvasEditing } from "./ProcessNode";
import { ruleLabelsOf, useKinds, useWords } from "./vocabulary";
import type { GraphEdge, GraphNode } from "./canvasGraph";
import glass from "./liquidGlass.module.css";
import css from "./DataSheet.module.css";

type Tab = "nodes" | "edges" | "components" | "composites" | "vocabulary" | "transfers" | "hydraulics";
export type DataFocus = "components" | "missing" | { node: string; component: string } | { component: string; unitError: string };
type Graph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  ui_state?: { composites?: import("./CompositeEditor").Composite[]; vocabulary?: { preset?: string; words?: Record<string, string> } };
  metadata?: {
    quantity_kinds?: import("./QuantityKinds").QuantityKind[];
    component_schema?: { unit?: string };
    authoring_mode?: string;
    template_source?: string;
    transfer_groups?: Record<string, Definition>;
    transfer_display?: Record<string, TransferDisplay>;
  };
};
type Change = { object_type: string; object_id: string; field: string; component?: string };
type Review = {
  status: string;
  base_revision: number;
  applied_revision?: number;
  changes: Change[];
} | null | undefined;
type Mutate = (operation: Record<string, unknown>, rev?: number) => Promise<boolean | undefined>;

const sized = ["tank", "udm", "asm1"];

export default function DataSheet({
  graph: g,
  revision,
  mutate,
  volumeModeSelect,
  review,
  selection,
  choose,
  onClose,
  onHeight,
  authoring,
  initialFocus,
}: {
  graph: Graph;
  initialFocus?: DataFocus | null;
  revision: number;
  mutate: Mutate;
  volumeModeSelect?: (node: GraphNode) => ReactNode;
  review: Review;
  selection: CanvasEditing;
  choose: (type: "node" | "edge", id: string) => void;
  onClose: () => void;
  onHeight: (height: number) => void;
  authoring?: { udm:boolean; request:(op:string,body:Record<string,unknown>)=>Promise<unknown>; catalog: InputEntry[]; loadEntry: (id: string) => Promise<unknown>; preview: (topology: Record<string, unknown>[]) => void; disabled: boolean };
}) {
  const keys: string[] = components(g);
  const fields = componentFields(g) as ComponentField[], missing = missingInitials(g);
  const material = fields.filter(f=>f.quantity_class!=="intensive").map(f=>f.key);
  const transfers = g.edges.filter(e => e.data?.kind === "transfer").length;
  const [tab, setTab] = useState<Tab>(selection?.type === "edge" ? "edges" : "nodes");
  const kinds = useKinds();
  const words = useWords();
  const unitError = initialFocus && typeof initialFocus === "object" && "unitError" in initialFocus ? initialFocus : null;
  const unitErrorId = useId();
  const unitCell = useRef<HTMLTableCellElement>(null);
  const root = useRef<HTMLElement>(null),
    scroll = useRef<HTMLDivElement>(null);
  const reportHeight = useRef(onHeight);
  reportHeight.current = onHeight;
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
  useEffect(() => {
    if (!initialFocus) return;
    if (initialFocus === "missing") { setTab("nodes"); return; }
    if (initialFocus === "components" || "unitError" in initialFocus) { setTab("components"); return; }
    setTab("nodes");
    const frame = requestAnimationFrame(() => {
      const label = CSS.escape(initialFocus.node + " " + initialFocus.component);
      root.current?.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [initialFocus]);
  useEffect(() => {
    if (tab === "components" && unitError) unitCell.current?.focus();
  }, [tab, unitError]);
  // Selecting on the canvas shows that object's row.
  useEffect(() => {
    if (selection?.type === "edge" && tab === "nodes") setTab("edges");
    if (selection?.type === "node" && tab === "edges") setTab("nodes");
  }, [selection?.type, selection?.id]);
  useEffect(() => {
    const box = scroll.current,
      row = box?.querySelector<HTMLElement>("tr[aria-current='true']");
    if (!box || !row) return;
    // Scroll the grid only; never move the sidebar or steal focus from the canvas.
    const r = row.getBoundingClientRect(),
      b = box.getBoundingClientRect(),
      head = box.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
    else if (r.top < b.top + head) box.scrollTop += r.top - b.top - head;
  }, [selection?.id, tab]);

  const name = (id: string) => String(g.nodes.find((n) => n.id === id)?.data.label || id);
  function cell(object_type: "node" | "edge", id: string, field: string, value: unknown, label: string, component?: string) {
    const affected = review?.changes?.some(
      (c) => c.object_type === object_type && c.object_id === id && c.field === field && c.component === component,
    );
    return (
      <Cell
        key={label}
        label={label}
        value={value}
        revision={revision}
        numeric={field !== "label"}
        highlight={!!affected && review?.status === "applied" && review.applied_revision === revision}
        proposed={!!affected && review?.status === "pending" && review.base_revision === revision}
        onCommit={(next: unknown, rev: number) =>
          mutate({ kind: "field", object_type, object_id: id, field, component, value: next }, rev)
        }
      />
    );
  }
  // ↑/↓ move to the same column of the neighbouring row; Enter commits and moves down.
  function onKey(e: React.KeyboardEvent<HTMLTableElement>) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || e.defaultPrevented) return;
    if (!["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
    const input = (e.target as HTMLElement).closest("input");
    const td = input?.closest("td, th");
    const tr = td?.closest("tr");
    if (!input || input.readOnly || !td || !tr) return;
    const col = [...tr.children].indexOf(td as HTMLElement),
      inner = [...td.querySelectorAll("input")].indexOf(input);
    const next = (e.key === "ArrowUp" ? tr.previousElementSibling : tr.nextElementSibling) as HTMLElement | null;
    const target = next?.children[col]?.querySelectorAll("input")[inner];
    if (!target) return;
    e.preventDefault();
    if (e.key !== "Enter") input.blur();
    requestAnimationFrame(() => {
      target.focus();
      target.select();
    });
  }
  const unit = (k: string) => componentUnit(g, k);
  const head = (label: ReactNode, u?: string) => (
    <th scope="col" className={css.num}>
      {label}
      {u && <small>{u}</small>}
    </th>
  );
  const tabs = [
    { value: "nodes" as Tab, label: <>节点 <small className={css.count}>{g.nodes.length}</small></> },
    { value: "edges" as Tab, label: <>连线 <small className={css.count}>{g.edges.length}</small></> },
    { value: "components" as Tab, label: <>组分 <small className={css.count}>{keys.length}</small></> },
    { value: "composites" as Tab, label: <>合成量 <small className={css.count}>{g.ui_state?.composites?.length ?? 0}</small></> },
    { value: "vocabulary" as Tab, label: <>用词</> },
    ...(authoring ? [{value:"hydraulics" as Tab,label:<>{words.flow}</>},{value:"transfers" as Tab, label:<>传质</>}] : []),
  ].map((t) => ({ ...t, id: "aw-data-tab-" + t.value, panelId: "aw-data-panel" })) as [
    { value: Tab; label: ReactNode; id: string; panelId: string },
    ...{ value: Tab; label: ReactNode; id: string; panelId: string }[],
  ];
  const current = (type: "node" | "edge", id: string) =>
    selection?.type === type && selection.id === id ? { "aria-current": true as const } : {};

  return (
    <section
      ref={root}
      data-dsh-control
      data-udm-sheet
      className={clsx(glass.sheet, css.sheet)}
      aria-label="工艺数据"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !(e.target as HTMLElement).closest("input, textarea, select")) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className={css.head}>
        <strong className={css.title}>工艺数据</strong>
        <SegmentedTabs<Tab> size="sm" className={css.tabs} label="工艺数据内容" value={tab} onChange={setTab} items={tabs} />
        <button type="button" className={css.close} aria-label="关闭工艺数据" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div id="aw-data-panel" role="tabpanel" aria-labelledby={"aw-data-tab-" + tab} className={css.body}>
        <div ref={scroll} className={css.scroll}>
          {tab === "nodes" && authoring && missing.length > 0 && <MissingInitials key={JSON.stringify(componentFields(g))}
            rows={missing} fields={fields} nodeName={id=>String(g.nodes.find(n=>n.id===id)?.data.label||id)}
            preview={authoring.preview} disabled={authoring.disabled} open={initialFocus==="missing"}/>}
          {tab === "nodes" && (
            <table className={clsx(cellCss.table, css.grid)} aria-label="节点数据" onKeyDown={onKey}>
              <thead>
                <tr>
                  <th scope="col">节点</th>
                  <th scope="col">类型</th>
                  {head("初始容积", "m³")}
                  {volumeModeSelect && <th scope="col">容积模式</th>}
                  {keys.map((k) => <React.Fragment key={k}>{head(k, unit(k))}</React.Fragment>)}
                </tr>
              </thead>
              <tbody>
                {g.nodes.map((n) => (
                  <tr key={n.id} {...current("node", n.id)} onClick={() => choose("node", n.id)} onFocus={() => choose("node", n.id)}>
                    <th scope="row">{cell("node", n.id, "label", n.data.label, n.id + " label")}</th>
                    <td className={css.kind} data-kind={n.type}>
                      {String(ownValue(kinds, n.type) || n.type)}
                    </td>
                    {sized.includes(n.type) ? (
                      <td className={css.num}>{cell("node", n.id, "volume", n.data.volume, n.id + " volume")}</td>
                    ) : (
                      <td className={css.none}>—</td>
                    )}
                    {volumeModeSelect && <td>{volumeModeSelect(n) ?? "—"}</td>}
                    {keys.map((k) =>
                      n.type === "output" && g.metadata?.authoring_mode !== "blank" && material.includes(k) ? (
                        <td key={k} className={css.none}>—</td>
                      ) : (
                        <td key={k} className={css.num}>
                          {cell("node", n.id, "concentration", ownValue(n.data, k), n.id + " " + k, k)}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === "edges" && (
            <table className={clsx(cellCss.table, css.grid)} aria-label="连线数据" onKeyDown={onKey}>
              <caption className={css.edgeCounts}>{words.flow}边 {g.edges.length - transfers} · 传质边 {transfers}</caption>
              <thead>
                <tr>
                  <th scope="col">连线</th>
                  {head("流量", "m³/h")}
                  {material.map((k) => <React.Fragment key={k}>{head(k, "a·x + b")}</React.Fragment>)}
                </tr>
              </thead>
              <tbody>
                {g.edges.map((e) => {
                  const transfer = e.data?.kind === "transfer";
                  const value = (k: string, field: string) => ownValue(ownValue(e.data?.concentration_transform, k), field);
                  return (
                    <tr key={e.id} {...current("edge", e.id)} onClick={() => choose("edge", e.id)} onFocus={() => choose("edge", e.id)}>
                      <th scope="row" className={css.link}>
                        <button type="button" onClick={() => choose("edge", e.id)}>
                          {name(e.source)} → {name(e.target)}
                        </button>
                        {transfer && <small className={css.transfer}>传质</small>}
                      </th>
                      {transfer ? (
                        <>
                          <td className={css.none}>—</td>
                          <td colSpan={Math.max(material.length, 1)} className={css.formula}>
                            {Object.entries(ownValue(g.metadata?.transfer_groups, e.data?.group ?? "")?.flux_g_h ?? {})
                              .map(([k, f]) => k + " · " + f + " " + componentMeasures(g,k).flux)
                              .join("；") || "—"}
                          </td>
                        </>
                      ) : (
                        <>
                          <td className={css.num}>{e.data?.flow_rule && e.data.flow_rule !== "fixed" ? ruleLabelsOf(words)[e.data.flow_rule] : cell("edge", e.id, "flow_rate", ownValue(e.data, "flow_rate"), e.id + " flow_rate")}</td>
                          {material.map((k) => (
                            <td key={k} className={css.num}>
                              <span className={css.ab}>
                                {cell("edge", e.id, "a", value(k, "a"), e.id + " " + k + " a", k)}
                                <i aria-hidden="true">x +</i>
                                {cell("edge", e.id, "b", value(k, "b"), e.id + " " + k + " b", k)}
                              </span>
                            </td>
                          ))}
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {tab === "hydraulics" && authoring && <HydraulicInputs kinds={g.metadata?.quantity_kinds} key={JSON.stringify([componentFields(g),g.nodes.filter(n => n.type === "input").map(n => n.id)])} nodes={g.nodes} edges={g.edges} fields={componentFields(g)} {...authoring} />}
          {tab === "transfers" && authoring && <TransferAuthoring nodes={g.nodes} edges={g.edges} groups={g.metadata?.transfer_groups ?? {}} displays={g.metadata?.transfer_display} components={keys} {...authoring} />}
          {tab === "composites" && <CompositeEditor graph={g} revision={revision} mutate={mutate} disabled={authoring?.disabled} />}
          {tab === "vocabulary" && <VocabularyEditor key={JSON.stringify(g.ui_state?.vocabulary ?? null)} graph={g} revision={revision} mutate={mutate} disabled={authoring?.disabled} />}
          {tab === "components" && authoring && <ComponentInputs kinds={g.metadata?.quantity_kinds} fields={componentFields(g)} nodes={g.nodes} {...authoring} />}
          {tab === "components" && (
            <table className={clsx(cellCss.table, css.grid)} aria-label="组分">
              <thead>
                <tr>
                  <th scope="col">组分</th>
                  <th scope="col">单位</th>
                  {authoring?.udm && <th scope="col">基准 / 稳定键</th>}
                  <th scope="col">已赋值节点</th>
                </tr>
              </thead>
              <tbody>
                {fields.map(field => {
                  const {key:k,basis_key} = field;
                  const error = unitError && unitError.component === k ? unitError.unitError : undefined;
                  return (
                    <tr key={k}>
                      <th scope="row" className={css.plain}>{k}</th>
                      <td className={css.plain} ref={error ? unitCell : undefined} tabIndex={error ? -1 : undefined}
                        aria-invalid={error ? true : undefined} aria-describedby={error ? unitErrorId : undefined}>
                        {unit(k) || "未指定"}{field.quantity_class==="intensive" && <small> · {classLabel(field)}</small>}
                        {error && <small className={css.unitError} id={unitErrorId}>{error}</small>}
                      </td>
                      {authoring?.udm && <td className={css.plain}>{componentMeasures(g,k).kind?.label ?? ([...new Set([reportingBasis(field),basis_key].filter(Boolean))].join(" / ") || "—")}</td>}
                      <td className={css.plain}>{g.nodes.filter((n) => ownValue(n.data, k) != null).length}</td>
                    </tr>
                  );
                })}
                <tr>
                  <th scope="row" className={css.plain}>默认单位</th>
                  <td>
                    <Cell
                      label="组分默认单位"
                      value={g.metadata?.component_schema?.unit}
                      revision={revision}
                      onCommit={(value: unknown, rev: number) => mutate({ kind: "default_unit", value }, rev)}
                    />
                  </td>
                  <td className={css.plain} />
                </tr>
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}
