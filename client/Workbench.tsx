import { TransferDraft, TransferInspector, type Definition as TransferDefinition } from "./TransferEditor";
import React, { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  ReactFlowProvider,
  applyNodeChanges,
  applyEdgeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type Viewport,
  type XYPosition,
} from "@xyflow/react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import RunPanel, { type RunControlsHandle } from "./RunPanel";
import type { Capacity } from "./CapacityReadout";
import type { SetupProps } from "./SetupPanel";
import FlowCanvas from "./upstream/FlowCanvas";
import { Cell } from "./upstream/DataPanel";
import { compileHydraulics, usesFlowRules } from "../shared/hydraulics.js";
import DataSheet, { type DataFocus } from "./DataSheet";
import type { InputEntry } from "./ComponentInputs";
import { addableNodeLabels, components, componentMeasures, componentUnit, missingInitials, ownValue, parseDocumentText, projectExportFilename, supportsVolumeMode, volumeModeLabels, zonesOf } from "../shared/document.js";
import { ruleLabelsOf, useKinds, useWords } from "./vocabulary";
import { CanvasActions, nodeTypes, type CanvasActionsValue, type CanvasEditing } from "./ProcessNode";
import { unbound, type AgentMode } from "./api";
import CanvasPalette from "./CanvasPalette";
import CanvasInspector from "./CanvasInspector";
import UdmPanel from "./UdmPanel";
import { emptyLocal, matrixSigns, reactorState, type UdmEditor, type UdmLocal, type UdmWorkspace } from "./udmModel";
import ProjectBar from "./ProjectBar";
import GuideCard from "./GuideCard";
import LiquidGlassDefs from "./LiquidGlassDefs";
import { readViewport, saveViewport } from "./viewportStorage";
import ProjectReview, { type ProjectAction, type ProjectPreview } from "./ProjectReview";
import ProposalCard, { ImportNotice, type CatalogSource } from "./ProposalCard";
import { overlay, proposalRows, proposalTitle, type FieldChange, type TopologyOp } from "./proposalPreview";
import { exampleTemplates } from "../shared/example-templates.js";
import css from "./Workbench.module.css";
import bsmCss from "./BsmCanvas.module.css";
import { canvasEdges, canvasNodes, type GraphEdge, type GraphNode, type Zone } from "./canvasGraph";
import ZoneLayer, { type ZoneDrag } from "./ZoneLayer";
import { GroupZoneActions, NodeZoneSelect, ZoneEditor } from "./ZonePanel";
import { useFlowLayout } from "./useFlowLayout";
import type { LayoutPatch } from "./proposalPreview";
import { autoPortOffset } from "../shared/flow-layout.js";

export default function Workbench({
  state,
  act,
  pending,
  report,
  runRequest,
  onResult,
  openUdm,
  runControls,
  requestedNode,
  setup,
  topRight,
  onOpenGuide,
  guide,
}: {
  state: {
    model: {
      project_id: string;
      revision: number;
      model_family: string;
      udm_workspace?: UdmWorkspace;
      editor: {
        graph_id?: string;
        name?: string;
        nodes: GraphNode[];
        edges: GraphEdge[];
        viewport?: { x: number; y: number; zoom: number };
        metadata?: {
          template_source?: string;
          asm1_variant?: string;
          authoring_mode?: string;
          component_schema?: { unit?: string };
          calculationParameters?: Record<string, unknown>;
          transfer_groups?: Record<string, TransferDefinition>;
        };
      };
    };
    catalog: { generation: number; active: string; items: { id: string; name: string }[]; archived?: { id: string; name: string }[] };
    input_catalog?: InputEntry[];
    compute_engines?: string[];
    capacity: Capacity;
    review?: {
      proposal_id: string;
      digest: string;
      status: string;
      source?: "chat" | "workbench";
      expires_at?: number;
      topology?: TopologyOp[];
      layout?: LayoutPatch;
      project_name: string;
      base_revision: number;
      applied_revision?: number;
      topology_review?: string[];
      capacity?: Capacity;
      catalog_sources?: CatalogSource[];
      combined_edit?: boolean;
      override_batch?: {node_id:string; changes:{name:string; before:number|null; after:number|null; default_value:number|null; unit:string}[]}[];
      binding_batch?: import("./udmModel").BindingReview[];
      project_action?: ProjectAction;
      template_id?: string;
      target_id?: string;
      target_name?: string;
      requested_name?: string;
      preview?: ProjectPreview;
      changes: FieldChange[];
      inlet_hydraulics?: { edge_id: string; flow_m3_h: number; reactor_id: string; volume_m3: number };
      /** Saved at once in 自动应用 mode. */
      auto?: boolean;
      /** The newest automatic edit (or, once undone, the one before it) can still be undone. */
      undoable?: boolean;
      undone_revision?: number;
    } | null;
    apply_mode?: AgentMode;
    authorization_revision?: number;
    udm_editors?: UdmEditor[];
  };
  act: (op: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean | undefined>;
  pending: boolean;
  report: (msg: string) => void;
  runRequest: (op: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
  onResult: (id: string) => void;
  openUdm: (id?: string) => void;
  runControls: React.RefObject<RunControlsHandle | null>;
  requestedNode: { id: string; project: string; type?: "node" | "edge" } | null;
  setup?: SetupProps;
  topRight?: React.ReactNode;
  onOpenGuide?: () => void;
  /** The 示例提问 card, while it is open. */
  guide?: { recovery: string | null; onClose: () => void } | null;
}) {
  const { model, catalog, review } = state;
  const projectName = catalog.items.find((item) => item.id === model.project_id)?.name || model.editor.name || "";
  const g = useMemo(() => model.editor, [model.project_id, model.revision]);
  const kinds = useKinds();
  const words = useWords();
  const bsm1 = model.model_family === "bsm1_open_steady";
  // The editable UDM example has no template marker. Give tall columns toolbar space
  // without changing the imported document or applying benchmark editing restrictions.
  const plantCanvas = bsm1 || g.metadata?.template_source === "clarifier_1d" ||
    (g.nodes.some(n => n.id === "L10") && g.edges.some(e => e.id === "clarifier_feed"));
  const missingInputs = useMemo(() => missingInitials(g), [g]);
  const needsInputs = g.metadata?.authoring_mode === "blank" && (!components(g).length || missingInputs.length > 0);
  const missingBinding = unbound(state, model.udm_workspace?.bindings);
  const canAddUdm = ["material_balance", "udm"].includes(model.model_family);
  const [nodes, setNodes] = useState<Node[]>([]),
    [edges, setEdges] = useState<Edge[]>([]);
  const [selection, select] = useState<CanvasEditing>(null);
  // Several nodes picked together (box selection or ⌘/Ctrl-click), and a selected zone.
  const [group, setGroup] = useState<string[]>([]);
  const [zoneId, setZoneId] = useState<string | null>(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // A switch made elsewhere ends an unfinished rename of the previous project.
  useEffect(() => setRenaming(false), [catalog.active]);
  const [initialFocus, focusInitial] = useState<DataFocus | null>(null);
  // A connection started from a node waits for its end to be picked on the canvas.
  const [pick, setPick] = useState<{ from: string; kind: "hydraulic" | "transfer" } | null>(null);
  const [transferDraft, setTransferDraft] = useState<{ source: string; target: string } | null>(null);
  const [focusLabel, setFocusLabel] = useState<string | null>(null);
  const [editing, setEditing] = useState<CanvasEditing>(null);
  // Unsaved edits of each UDM reactor's model survive deselecting the reactor.
  const [udmLocal, setUdmLocal] = useState<Record<string, UdmLocal>>({});
  const [sheetHeight, setSheetHeight] = useState(0);
  // An agent's parameter or topology proposal is laid over the canvas while it waits.
  const proposal = review && !review.project_action ? review : null;
  const proposalKey = review ? review.proposal_id + ":" + review.status : "";
  const [dismissed, setDismissed] = useState("");
  const [proposalFocus, setProposalFocus] = useState<string | null>(null);
  const [cardBottom, setCardBottom] = useState(0);
  const preview = useMemo(
    () => (proposal?.status === "pending" ? overlay(g, proposal.topology, proposal.changes, proposal.layout) : null),
    [proposalKey, model.project_id, model.revision],
  );
  // An inlet whose series the proposal replaces or clears shows no curve until it is applied.
  const reseries = new Set(preview ? (proposal?.topology ?? []).filter((op) => op.kind === "import_forcing" || op.kind === "clear_forcing").map((op) => op.id) : []);
  useEffect(() => setProposalFocus(null), [proposalKey]);
  // A new proposal takes the canvas: side panels close so the card and the preview stay clear.
  const waiting = review?.status === "pending" ? review.proposal_id : "";
  useEffect(() => {
    if (!waiting) return;
    select(null);
    setGroup([]);
    setZoneId(null);
    setDataOpen(false);
    setPick(null);
    setTransferDraft(null);
  }, [waiting]);
  const nodeName = (id: string) => String(g.nodes.find((n) => n.id === id)?.data.label || id);
  const dragRev = useRef<number | null>(null),
    canvas = useRef<HTMLDivElement>(null),
    file = useRef<HTMLInputElement>(null),
    backupInput = useRef<HTMLInputElement>(null),
    backupFile = useRef<File | null>(null);
  useEffect(() => {
    if (review?.project_action !== "restore_file" || review.status !== "pending") backupFile.current = null;
  }, [review?.proposal_id, review?.status]);
  useEffect(() => {
    if (requestedNode && requestedNode.project === model.project_id) {
      setDataOpen(false);
      select({ type: requestedNode.type ?? "node", id: requestedNode.id });
    }
  }, [requestedNode, model.project_id]);
  const selectedNode =
    selection?.type === "node"
      ? g.nodes.find((n) => n.id === selection.id)
      : null;
  const selectedKind = selectedNode ? String(ownValue(kinds, selectedNode.type) || selectedNode.type) : "";
  const selectedName = selectedNode ? String(selectedNode.data.label || selectedNode.id) : "";
  const selectedEdge =
    selection?.type === "edge"
      ? g.edges.find((e) => e.id === selection.id)
      : null;
  const editors = model.model_family === "udm" ? state.udm_editors ?? [] : [];
  const selectedUdm = selectedNode?.type === "udm" ? editors.find((e) => e.node_id === selectedNode.id) : undefined;
  const zones: Zone[] = zonesOf(g);
  const selectedZone = zoneId ? zones.find((z) => z.id === zoneId) ?? null : null;
  const grouped = group.filter((id) => g.nodes.some((n) => n.id === id));
  const room = {
    beside: !dataOpen && !!(transferDraft || (!pick && ((selectedNode && !selectedUdm) || selectedEdge || selectedZone || grouped.length > 1))),
    below: dataOpen || (selectedUdm && !pick) ? sheetHeight : 0,
  };
  const udmBadges = Object.fromEntries(
    editors.map((e) => {
      const r = reactorState(e, udmLocal[e.node_id] ?? emptyLocal, model);
      return [e.node_id, { label: r.status.label, tone: r.status.tone, signs: matrixSigns(r.candidate) }];
    }),
  );
  const udmKey = JSON.stringify(udmBadges);
  const kindOf = (id: string) => g.nodes.find((n) => n.id === id)?.type;
  function pickable(id: string): "yes" | "no" | undefined {
    if (!pick) return undefined;
    if (id === pick.from) return undefined;
    const t = kindOf(id);
    if (pick.kind === "transfer") return t && !["input", "output"].includes(t) ? "yes" : "no";
    const duplicate = g.edges.some((e) => e.source === pick.from && e.target === id && e.data?.kind !== "transfer");
    return t !== "input" && !duplicate ? "yes" : "no";
  }
  async function finishPick(target: string) {
    if (!pick) return;
    const source = pick.from;
    setPick(null);
    if (pick.kind === "transfer") {
      select(null);
      setTransferDraft({ source, target });
      return;
    }
    const id = "edge_" + crypto.randomUUID().slice(0, 8);
    if (await mutate({ kind: "connect", id, source, target })) {
      select({ type: "edge", id });
      setFocusLabel(id + " flow_rate");
    }
  }
  function choose(type: "node" | "edge", item: { id: string } | null | undefined, additive = false) {
    // Objects a proposal would add, or the new route of a link it reconnects, are not in the project yet.
    if (item && !(type === "node" ? g.nodes : g.edges).some((x: { id: string }) => x.id === item.id)) return;
    // ⌘/Ctrl-click: React Flow adds the node to its selection, which onNodesChange reports.
    if (additive && type === "node" && !pick) return;
    setGroup([]);
    setZoneId(null);
    if (pick) {
      // Clicks on the canvas pick the end; the empty canvas or another kind of object cancels.
      if (type === "node" && item) {
        if (pickable(item.id) === "yes") void finishPick(item.id);
        return;
      }
      if (type === "node" || item) setPick(null);
      if (!item) return;
    }
    if (item) {
      setTransferDraft(null);
      select({ type, id: item.id });
    } else select((prev) => (prev?.type === type ? null : prev));
  }
  useEffect(() => {
    if (!pick) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPick(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pick]);
  // A field asked to take focus once its object is on screen, such as a new edge's flow.
  useEffect(() => {
    if (!focusLabel) return;
    const input = canvas.current?.querySelector<HTMLInputElement>(`input[aria-label="${CSS.escape(focusLabel)}"]`);
    if (!input) return;
    // The inspector stays hidden through its entry delay, so retry until focus lands.
    let frame = 0,
      tries = 0;
    const attempt = () => {
      input.focus();
      if (document.activeElement === input) input.select();
      if (document.activeElement === input || ++tries > 60) setFocusLabel(null);
      else frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  });
  // Deleted routes stay on the canvas as ghosts but take no hydraulic flow or port.
  const active = useMemo(() => preview ? {
    ...preview.graph,
    nodes: preview.graph.nodes.filter(n => preview.nodes[n.id]?.diff !== "gone"),
    edges: preview.graph.edges.filter(e => preview.edges[e.id] !== "gone"),
  } : g, [g, preview]);
  const initialFlows = useMemo(() => {
    if (!usesFlowRules(active)) return null;
    try {
      const {report}=compileHydraulics(active,{hours:0,time_h:0});
      return new Map<string,number>(report.flows.map((e:{id:string;first:number})=>[e.id,e.first]));
    } catch { return new Map<string,number>(); }
  }, [active]);
  const pickKey = pick ? pick.from + pick.kind : "";
  const shown = useFlowLayout(preview?.graph ?? g, canvas, active);
  useEffect(() => {
    const ghost = (diff?: string) => diff === "add" || diff === "gone";
    setNodes(
      canvasNodes(shown, grouped.length > 1 ? grouped : selectedNode?.id ?? null, (n) => ({
        ...(udmBadges[n.id] ? { __awUdm: udmBadges[n.id] } : {}),
        ...(n.type === "input" && n.forcing && !reseries.has(n.id) ? { __awSeries: n.forcing } : {}),
        ...(pick ? { __awPick: pickable(n.id) } : {}),
        ...(preview?.nodes[n.id] ? { __awDiff: { ...preview.nodes[n.id], focus: proposalFocus === n.id } } : {}),
      })).map((n) => (ghost(preview?.nodes[n.id]?.diff) ? { ...n, draggable: false, selectable: false, connectable: false } : n)),
    );
    setEdges(
      canvasEdges(shown, {
        selected: proposalFocus && preview?.edges[proposalFocus] ? proposalFocus : selectedEdge?.id ?? null,
        compact: bsm1 || !!initialFlows,
        ...(initialFlows?{flowOf:(e:GraphEdge)=>initialFlows.get(e.id)??(e.data?.flow_rule && e.data.flow_rule!=="fixed" || e.data?.flow_rate==null || e.data.flow_rate==="" ? null : Number(e.data.flow_rate))}:{}),
        extra: (e) => ({...(preview?.edges[e.id] ? { __awDiff: preview.edges[e.id] } : {}), readOnly: ghost(preview?.edges[e.id]) || ["balance","inlet"].includes(e.data?.flow_rule??"")}),
      }).map((e) => (ghost(preview?.edges[e.id]) ? { ...e, selectable: false, focusable: false } : e)),
    );
  }, [shown, selection?.type, selection?.id, grouped.join("\n"), udmKey, pickKey, preview, proposalFocus]);
  const base = {
    model_id: model.project_id,
    expected_generation: catalog.generation,
    expected_revision: model.revision,
  };
  const mutate = (operation: Record<string, unknown>, rev = model.revision) =>
    act("edit", { ...base, expected_revision: rev, operation });
  function addAt(type: string, xy: XYPosition, automatic = false) {
    mutate({
      kind: "add_node",
      type,
      id: type + "_" + crypto.randomUUID().slice(0, 8),
      x: xy.x,
      y: xy.y,
      ...(automatic && { placement: "auto" }),
    });
  }
  function connect(c: Connection | { source: string; target: string }) {
    mutate({
      kind: "connect",
      id: "edge_" + crypto.randomUUID().slice(0, 8),
      ...c,
      ...("sourceHandle" in c && autoPortOffset(c.sourceHandle) !== null ? { sourceHandle: c.sourceHandle!.split("-")[0] + "-source" } : {}),
      ...("targetHandle" in c && autoPortOffset(c.targetHandle) !== null ? { targetHandle: c.targetHandle!.split("-")[0] + "-target" } : {}),
    });
  }
  function removeObject(target: CanvasEditing) {
    if (target)
      mutate({ kind: "delete", object_type: target.type, id: target.id });
  }
  const remove = () => removeObject(selection);
  // A zone's nodes follow its name tab; the move is saved once, when the tab is let go.
  const zoneDrag = useRef<{ id: string; rev: number; from: Map<string, XYPosition> } | null>(null);
  function dragZone(d: ZoneDrag, end: boolean) {
    const z = zones.find((x) => x.id === d.id);
    if (!z) return;
    zoneDrag.current ??= {
      id: d.id,
      rev: model.revision,
      from: new Map(g.nodes.filter((n) => z.node_ids.includes(n.id)).map((n) => [n.id, n.position])),
    };
    const { from, rev } = zoneDrag.current;
    const place = (dx: number, dy: number) =>
      setNodes((old) => old.map((n) => (from.has(n.id) ? { ...n, position: { x: from.get(n.id)!.x + dx, y: from.get(n.id)!.y + dy } } : n)));
    place(d.dx, d.dy);
    if (!end) return;
    zoneDrag.current = null;
    if (!d.dx && !d.dy) return;
    void mutate({ kind: "move_nodes", moves: [...from].map(([id, p]) => ({ id, x: p.x + d.dx, y: p.y + d.dy })) }, rev).then((ok) => {
      if (!ok) place(0, 0);
    });
  }
  // An edit may still be in flight; run a keyboard delete once it settles.
  const queuedDelete = useRef<CanvasEditing>(null);
  useEffect(() => {
    const target = queuedDelete.current;
    if (pending || !target) return;
    queuedDelete.current = null;
    if ([...g.nodes, ...g.edges].some((x: { id: string }) => x.id === target.id)) removeObject(target);
  }, [pending, model.revision]);
  const canvasActions: CanvasActionsValue = {
    editing,
    setEditing,
    revision: model.revision,
    selectEdge: (id) => {
      if (g.edges.some((e: { id: string }) => e.id === id)) select({ type: "edge", id });
    },
    rename: async (id, label, rev) =>
      !!(await mutate({ kind: "field", object_type: "node", object_id: id, field: "label", value: label }, rev)),
    setFlow: async (id, value, rev) =>
      !!(await mutate({ kind: "field", object_type: "edge", object_id: id, field: "flow_rate", value }, rev)),
  };
  // Keys act on the focused canvas object, falling back to the current selection.
  function onCanvasKey(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode===229 || e.defaultPrevented) return;
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, select, [contenteditable]")) return;
    const focusedZone = el.closest("[data-zone-id]")?.getAttribute("data-zone-id") ?? (!el.closest(".react-flow__node, .react-flow__edge") ? selectedZone?.id : undefined);
    if (focusedZone) {
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        // Dissolving a zone keeps its nodes.
        if (!pending) void mutate({ kind: "delete_zone", id: focusedZone }).then((ok) => ok && setZoneId(null));
        return;
      }
      if (e.key === "Escape") {
        setZoneId(null);
        return;
      }
    }
    if (grouped.length > 1 && e.key === "Escape") {
      setGroup([]);
      return;
    }
    const focusedNode = el.closest(".react-flow__node")?.getAttribute("data-id");
    const focusedEdge = el.closest(".react-flow__edge")?.getAttribute("data-id");
    const target: CanvasEditing = focusedNode
      ? { type: "node", id: focusedNode }
      : focusedEdge
        ? { type: "edge", id: focusedEdge }
        : selection;
    if (!target) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (pending) queuedDelete.current = target;
      else removeObject(target);
    } else if (e.key === "F2" || e.key === "Enter") {
      const transfer = target.type === "edge" && g.edges.find((x: { id: string }) => x.id === target.id)?.data?.kind === "transfer";
      if (transfer) return;
      e.preventDefault();
      select(target);
      setEditing(target);
    } else if (e.key === "Escape") select(null);
  }
  const initialViewport = useMemo(
    () => readViewport(model.project_id, g.graph_id, g.viewport),
    [model.project_id, g.graph_id],
  );
  const store = () => ({
    nodes,
    edges,
    viewport: initialViewport,
    addAt,
    onConnect: connect,
    onKeyDown: onCanvasKey,
    setSelectedNode: (n: Node | null, additive?: boolean) => choose("node", n, additive),
    setSelectedEdge: (e: Edge | null) => choose("edge", e),
    onNodesChange: (cs: NodeChange[]) => {
      setNodes((old) => applyNodeChanges(cs, old));
      // A box selection or ⌘/Ctrl-click that picks several nodes opens the group's actions.
      const picks = cs.filter((c) => c.type === "select");
      if (!picks.length) return;
      const now = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
      for (const c of picks) {
        if (c.type !== "select") continue;
        if (c.selected) now.add(c.id);
        else now.delete(c.id);
      }
      const ids = g.nodes.map((n) => n.id).filter((id) => now.has(id));
      if (ids.length > 1) {
        setGroup(ids);
        setZoneId(null);
        select(null);
        setTransferDraft(null);
      } else if (grouped.length > 1) {
        setGroup([]);
        if (ids.length === 1) select({ type: "node", id: ids[0] });
      }
    },
    onEdgesChange: (cs: EdgeChange[]) => setEdges((old) => applyEdgeChanges(cs, old)),
    onNodeDragStart: () => {
      dragRev.current = model.revision;
    },
    onNodeDragStop: (_: React.MouseEvent, n: Node, dragged: Node[] = [n]) => {
      // Every node of a multiple selection moves, in one revision.
      const moved = dragged.filter((x) => g.nodes.some((m) => m.id === x.id));
      mutate(
        moved.length > 1
          ? { kind: "move_nodes", moves: moved.map((x) => ({ id: x.id, ...x.position })) }
          : { kind: "move", id: n.id, ...n.position },
        dragRev.current ?? model.revision,
      );
      dragRev.current = null;
    },
    onMoveEnd: (v: Viewport) => saveViewport(model.project_id, g.graph_id, v),
    sheetHeight: dataOpen || selectedUdm ? sheetHeight : 0,
    frame: preview && proposal ? { key: proposal.proposal_id, top: cardBottom } : null,
    underlay: (
      <ZoneLayer
        zones={preview?.zones ?? zones}
        selected={zoneId}
        readOnly={!!preview || pending}
        onSelect={(id) => {
          setPick(null);
          setTransferDraft(null);
          select(null);
          setGroup([]);
          setDataOpen(false);
          setZoneId(id);
        }}
        onDrag={(d) => dragZone(d, false)}
        onDragEnd={(d) => dragZone(d, true)}
      />
    ),
  });
  function exportModel() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(model, null, 2) + "\n"], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.download = projectExportFilename(projectName, model.project_id);
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const [diagnostic, setDiagnostic] = useState<{ name: string; version?: string; raw: string } | null>(null);
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      if (f.size > 4 * 1024 * 1024) throw Error("文件超过 4 MiB");
      const raw = await f.text();
      const doc = parseDocumentText(raw);
      if (
        doc.schema_version &&
        !["aw_project.v1", "canvas_graph.v1", "aw_project.v2", "canvas_graph.v2"].includes(doc.schema_version)
      ) {
        setDiagnostic({ name: f.name, version: String(doc.schema_version), raw: JSON.stringify(doc, null, 2) });
        return;
      }
      setDiagnostic(null);
      if (!(await act("import", { ...base, document: doc }))) {
        setDiagnostic({ name: f.name, raw });
      }
    } catch (err) {
      report("导入失败 · " + (err instanceof Error ? err.message : String(err)));
    }
  }
  const keys = components(g);
  const flowCanvas = (nodes.length > 0 || !g.nodes.length) && <FlowCanvas store={store} nodeTypes={nodeTypes} />;
  // Inspector fields reuse the table's revision-aware cell, labelled for this panel only.
  function nodeCell(n: GraphNode, field: string, value: unknown, component: string | undefined = undefined) {
    const label = "属性 " + n.id + " " + (component || field);
    return (
      <Cell key={label} label={label} value={value} revision={model.revision} numeric={field !== "label"}
        onCommit={(value: unknown, rev: number) =>
          mutate({ kind: "field", object_type: "node", object_id: n.id, field, component, value }, rev)
        }
      />
    );
  }
  function volumeModeSelect(n: GraphNode) {
    if (!supportsVolumeMode(n.type, model.model_family)) return null;
    return (
      <select aria-label={nodeName(n.id) + " 容积模式"} value={n.volume_mode ?? "fixed"} disabled={pending}
        onChange={e => void act("edit-preview", { ...base, topology: [
          { kind: "set_volume_mode", id: n.id, volume_mode: e.target.value },
        ] })}>
        {Object.entries(volumeModeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    );
  }
  function edgeField(edge: GraphEdge, field: string, component: string | undefined = undefined) {
    const value = component
      ? ownValue(
          ownValue(edge.data?.concentration_transform, component),
          field,
        )
      : ownValue(edge.data, field);
    const label =
      edge.id + " " + [component, field].filter(Boolean).join(" ");
    return (
        <Cell key={label}
          label={label}
          numeric
          value={value}
          revision={model.revision}
          onCommit={(value: unknown, rev: number) =>
            mutate(
              {
                kind: "field",
                object_type: "edge",
                object_id: edge.id,
                field,
                component,
                value,
              },
              rev,
            )
          }
        />
    );
  }
  return (
    <>
      <input
        ref={file}
        type="file"
        hidden
        accept=".json,application/json"
        onChange={onFile}
        aria-label="模型文件"
      />
      <input ref={backupInput} type="file" hidden accept=".zip,.json" aria-label="完整备份文件"
        onChange={async event => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!selected) return;
          if (!selected.size || selected.size > 256 * 1024 * 1024) return report("备份为空或超过 256 MiB");
          if (await act("backup-preview", {...base, filename:selected.name, file:selected})) {
            backupFile.current = selected;
            setDiagnostic(null);
          }
        }}/>
      <section className="aw-model-sheet" aria-label="工艺模型工作区">
      <div className="aw-canvas-size">
      <div className={clsx("aw-canvas", plantCanvas && bsmCss.diagramCanvas)} ref={canvas} tabIndex={0} aria-label="工艺画布">
        <LiquidGlassDefs containerRef={canvas} />
        <ReactFlowProvider>
          <CanvasActions.Provider value={canvasActions}>
            {plantCanvas ? <div className={bsmCss.diagramViewport}>{flowCanvas}</div> : flowCanvas}
            <div className={clsx("aw-canvas-top", css.toolbar)} data-aw-fit="top">
              <CanvasPalette
                startCollapsed={bsm1}
                kinds={Object.keys(addableNodeLabels).filter(type => type !== "udm" || canAddUdm).map(type => [type, kinds[type]])}
                add={(type, xy) => addAt(type, xy, true)}
                disabled={pending}
                dataOpen={dataOpen}
                toggleData={() => {
                  setPick(null);
                  focusInitial(null);
                  setDataOpen((v) => !v);
                }}
              />
              <div className="aw-canvas-top-right">
                <ProjectBar
                  items={catalog.items}
                  active={catalog.active}
                  disabled={pending}
                  select={(id) => act("select", { ...base, target_id: id })}
                  summary={g.nodes.length + " 节点 · " + g.edges.length + " 边"}
                  renaming={renaming}
                  rename={(name) => act("project-apply", { ...base, action: "rename", name })}
                  closeRename={() => setRenaming(false)}
                  mode={state.apply_mode ?? "confirm"}
                  setMode={(mode) => mode === "full_auto"
                    ? act("enable-full-auto", { model_id: model.project_id, expected_generation: catalog.generation })
                    : act("apply-mode", { mode })}
                  actions={[
                    { id: "udm-blank", label: "空白 UDM 项目", run: () => act("project-preview", { ...base, template_id: "udm_blank" }) },
                    { id: "examples", label: "示例", submenu: exampleTemplates.map(({ id, name }) => ({
                      id: "example-" + id, label: id === "mixed_tank" ? "混合槽" : name,
                      run: () => act("project-preview", { ...base, template_id: id }),
                    })) },
                    ...(model.model_family === "material_balance"
                      ? [{ id: "udm-convert", label: "转为 UDM 副本", run: async () => { if (await act("udm-create", { ...base, convert: true })) openUdm(); } }]
                      : []),
                    { type: "separator" as const, id: "files" },
                    { id: "arrange", label: "整理流程图", disabled: g.nodes.length < 2 || !!waiting || !!editing,
                      run: () => act("edit-preview", { ...base, topology: [{kind:"arrange_layout", id:"graph"}] }) },
                    { id: "import", label: "导入副本", run: () => file.current?.click() },
                    { id: "export", label: "导出项目", run: exportModel },
                    { id: "backup", label: "完整备份（ZIP）", disabled:pending,
                      run: () => act("backup-download", base) },
                    { id: "restore-file", label: "从备份恢复副本", disabled:pending,
                      run: () => backupInput.current?.click() },
                    { type: "separator" as const, id: "project" },
                    { id: "rename", label: "重命名当前项目", run: () => setRenaming(true) },
                    { id: "duplicate", label: "复制当前项目", run: () => act("project-apply", { ...base, action: "duplicate" }) },
                    { id: "archive", label: "归档项目", disabled: catalog.items.length < 2,
                      submenu: catalog.items.filter((p) => p.id !== catalog.active).map((p) => ({ id: "archive:" + p.id, label: p.name,
                        run: () => act("project-preview", { ...base, action: "archive", target_id: p.id }) })) },
                    { id: "restore", label: "恢复项目", disabled: !catalog.archived?.length,
                      submenu: (catalog.archived ?? []).map((p) => ({ id: "restore:" + p.id, label: p.name,
                        run: () => act("project-preview", { ...base, action: "restore", target_id: p.id }) })) },
                    ...(onOpenGuide
                      ? [
                          { type: "separator" as const, id: "help" },
                          { id: "guide", label: "示例提问与项目恢复", run: onOpenGuide },
                        ]
                      : []),
                  ]}
                />
                {topRight}
              </div>
            </div>
            {/* Cards step aside for an open inspector and stay above a docked sheet. */}
            {review?.project_action && review.preview && dismissed !== proposalKey && !guide && !diagnostic && (
              <ProjectReview
                key={review.proposal_id}
                graph={review.preview}
                action={review.project_action}
                targetName={review.target_name}
                fromChat={review.source === "chat" && review.project_action !== "restore_file"}
                source={review.project_name}
                revision={review.base_revision}
                status={review.status}
                expiresAt={review.expires_at}
                busy={pending}
                decide={(decision) => {
                  if (review.project_action === "restore_file" && decision === "approve") {
                    if (review.source !== "chat" && !backupFile.current) {
                      report("请重新选择备份文件，核对预览后再确认");
                      backupInput.current?.click();
                      return;
                    }
                    void act("backup-confirm", {proposal_id:review.proposal_id, digest:review.digest,
                      file:review.source === "chat" ? undefined : backupFile.current});
                    return;
                  }
                  void act("decide", { proposal_id: review.proposal_id, digest: review.digest, decision });
                }}
                retry={() => {
                  if (review.project_action === "restore_file") { backupInput.current?.click(); return; }
                  void act("project-preview", { ...base, retry_proposal_id: review.proposal_id, action: review.project_action,
                    template_id: review.template_id, target_id: review.target_id, name: review.requested_name });
                }}
                onDismiss={() => setDismissed(proposalKey)}
                room={room}
              />
            )}
            {diagnostic && (
              <ImportNotice
                {...diagnostic}
                room={room}
                onClose={() => setDiagnostic(null)}
                onPick={() => {
                  setDiagnostic(null);
                  file.current?.click();
                }}
              />
            )}
            {proposal && dismissed !== proposalKey && !guide && !diagnostic && (
              <ProposalCard
                key={proposal.proposal_id}
                label={proposal.binding_batch ? "反应池绑定审阅" : proposal.topology?.length ? "拓扑变更审阅" : "参数变更审阅"}
                title={proposal.combined_edit ? "初值与逐池参数" : proposal.override_batch ? "批量覆盖同版本参数" : proposal.binding_batch ? "绑定反应模型" : proposalTitle(g, proposal.topology, proposal.changes)}
                bindingCount={proposal.override_batch?.length ?? proposal.binding_batch?.length}
                capacity={proposal.capacity}
                sources={proposal.catalog_sources}
                groups={proposal.override_batch ? [...(proposal.combined_edit ? proposalRows(g,proposal.topology,proposal.changes,proposal.layout) : []), ...proposal.override_batch.map(b => ({title:nodeName(b.node_id), rows:b.changes.map(c =>
                  ({ids:[b.node_id], diff:"mod" as const, verb:"覆盖", what:c.name, unit:c.unit,
                    from:c.before === null ? "定义值 " + (c.default_value ?? "待填写") : String(c.before),
                    to:c.after === null ? "定义值 " + (c.default_value ?? "待填写") : String(c.after)}))}))] :
                  proposal.binding_batch?.map(b => ({title:nodeName(b.node_id),rows:[
                  {ids:[b.node_id],diff:"mod",verb:"绑定",what:b.name,sub:b.hash,to:"v"+b.version},
                  {ids:[b.node_id],diff:"mod",verb:"映射",what:b.variable_bindings.every(v => v.local_var===v.canonical_var) ? "同名组分" : "局部 → 项目",
                    to:b.variable_bindings.map(v => v.local_var===v.canonical_var ? v.local_var : v.local_var+" → "+v.canonical_var).join("，")},
                  ...Object.entries(b.parameter_overrides).map(([name,v]) => ({ids:[b.node_id],diff:"mod" as const,verb:"覆盖",
                    what:name,to:String(v),unit:b.parameter_units[name]}))]})) ??
                  proposalRows(g, proposal.topology, proposal.changes, proposal.layout)}
                status={proposal.status}
                fromChat={proposal.source === "chat"}
                baseRevision={proposal.base_revision}
                revision={model.revision}
                appliedRevision={proposal.applied_revision}
                expiresAt={proposal.expires_at}
                saved={proposal.auto || proposal.combined_edit ? {
                  automatic: !!proposal.auto, undoable: !!proposal.undoable, undoneRevision: proposal.undone_revision,
                } : undefined}
                undo={() => {
                  void act("undo", proposal.status === "undone" ? {} : { proposal_id: proposal.proposal_id });
                }}
                keep={
                  proposal.inlet_hydraulics &&
                  "保持不变：连线 " + proposal.inlet_hydraulics.edge_id + " 流量 " + proposal.inlet_hydraulics.flow_m3_h + " m³/h，" +
                    proposal.inlet_hydraulics.reactor_id + " 池容 " + proposal.inlet_hydraulics.volume_m3 + " m³"
                }
                busy={pending}
                focus={proposalFocus}
                setFocus={setProposalFocus}
                decide={(decision) => {
                  void act("decide", { proposal_id: proposal.proposal_id, digest: proposal.digest, decision });
                }}
                onDismiss={() => setDismissed(proposalKey)}
                onBottom={setCardBottom}
                room={room}
              />
            )}
            {guide && (
              <GuideCard
                family={model.model_family}
                project={projectName}
                recovery={guide.recovery}
                onClose={guide.onClose}
              />
            )}
            {pick && (
              <ConnectPicker
                kind={pick.kind}
                from={nodeName(pick.from)}
                targets={g.nodes.filter((n) => pickable(n.id) === "yes").map((n) => ({ id: n.id, label: nodeName(n.id) }))}
                choose={(id) => void finishPick(id)}
                cancel={() => setPick(null)}
              />
            )}
            {dataOpen && (
              <DataSheet
                graph={g}
                revision={model.revision}
                mutate={mutate}
                volumeModeSelect={bsm1 ? undefined : volumeModeSelect}
                authoring={canAddUdm ? { udm:model.model_family==="udm", request:(op,body)=>runRequest(op,{...(op==="hydraulic-check"?{model_id:model.project_id,expected_revision:model.revision}:{}),...body}), catalog: state.input_catalog ?? [], disabled: pending,
                  loadEntry: id => runRequest("catalog-entry", { entry_id:id }),
                  preview: topology => { void act("edit-preview", { ...base, topology }); } } : undefined}
                review={review}
                initialFocus={initialFocus}
                selection={selection}
                choose={(type, id) => select((prev) => (prev?.type === type && prev.id === id ? prev : { type, id }))}
                onClose={() => { setDataOpen(false); focusInitial(null); }}
                onHeight={setSheetHeight}
              />
            )}
            {!dataOpen && transferDraft && (
              <CanvasInspector kind="新传质边" title={nodeName(transferDraft.source) + " → " + nodeName(transferDraft.target)} onClose={() => setTransferDraft(null)}>
                <TransferDraft
                  unitsOf={k => componentMeasures(g,k)}
                  components={keys}
                  disabled={pending}
                  cancel={() => setTransferDraft(null)}
                  create={async (component, formula) => {
                    const id = "transfer_" + crypto.randomUUID().slice(0, 8);
                    if (await mutate({ kind: "add_transfer", id, ...transferDraft, component, formula })) {
                      setTransferDraft(null);
                      select({ type: "edge", id });
                    }
                  }}
                />
              </CanvasInspector>
            )}
            {!dataOpen && !pick && selectedNode && selectedUdm && (
              <UdmPanel
                key={selectedUdm.node_id}
                editor={selectedUdm}
                peers={editors}
                zones={zones}
                generation={catalog.generation}
                catalog={{entries:state.input_catalog ?? [], load:id => runRequest("catalog-entry", {entry_id:id})}}
                model={model}
                local={udmLocal[selectedUdm.node_id] ?? emptyLocal}
                setLocal={(update) =>
                  setUdmLocal((prev) => ({ ...prev, [selectedUdm.node_id]: update(prev[selectedUdm.node_id] ?? emptyLocal) }))
                }
                act={act}
                pending={pending}
                preflight={() => {
                  select(null);
                  runControls.current?.prepare();
                }}
                onClose={() => select(null)}
                onHeight={setSheetHeight}
                volume={selectedNode.data.volume}
                volumeMode={volumeModeSelect(selectedNode)}
                initial={(k) => ownValue(selectedNode.data, k)}
                unitOf={(k) => componentUnit(g, k)}
                onProjectUnit={(component, unitError) => {
                  focusInitial({ component, unitError });
                  setDataOpen(true);
                }}
                nodeField={(field, value, label, component) => (
                  <Cell key={label} label={label} value={value} revision={model.revision} numeric
                    onCommit={async (next: unknown, rev: number) => {
                      const ok = await mutate({ kind: "field", object_type: "node", object_id: selectedNode.id, field, component, value: next }, rev);
                      // The sheet's own edit to the reactor is not a conflict for its unsaved model.
                      if (ok)
                        setUdmLocal((prev) => {
                          const l = prev[selectedNode.id];
                          return l?.origin?.project === rev ? { ...prev, [selectedNode.id]: { ...l, origin: { ...l.origin, project: rev + 1 } } } : prev;
                        });
                      return ok;
                    }}
                  />
                )}
              />
            )}
            {!dataOpen && !pick && selectedZone && (
              <CanvasInspector kind="分区" title={selectedZone.label} id={selectedZone.id} onClose={() => setZoneId(null)}>
                <ZoneEditor
                  zone={selectedZone}
                  names={nodeName}
                  revision={model.revision}
                  disabled={pending}
                  mutate={mutate}
                  onDissolve={() => void mutate({ kind: "delete_zone", id: selectedZone.id }).then((ok) => ok && setZoneId(null))}
                  onSelectNode={(id) => {
                    setZoneId(null);
                    select({ type: "node", id });
                  }}
                />
              </CanvasInspector>
            )}
            {!dataOpen && !pick && grouped.length > 1 && (
              <CanvasInspector kind="多选" title={grouped.length + " 个节点"} onClose={() => setGroup([])}>
                <GroupZoneActions
                  key={grouped.join("\n") + ":" + zones.length}
                  ids={grouped}
                  zones={zones}
                  disabled={pending}
                  mutate={mutate}
                  onCreated={(id) => {
                    setGroup([]);
                    setZoneId(id);
                  }}
                />
              </CanvasInspector>
            )}
            {!dataOpen && !pick && selectedNode && !selectedUdm && (
              <CanvasInspector kind={selectedKind} title={selectedName} id={selectedNode.id} onClose={() => select(null)}>
                {canAddUdm && selectedNode.type === "tank" && (
                  <Button size="sm" disabled={pending} onClick={() => void act("edit-preview", { ...base,
                    topology: [{ kind: "convert_node", id: selectedNode.id, expected_type: "tank", type: "udm" }] })}>
                    转为 {kinds.udm}
                  </Button>
                )}
                <div className="aw-inspector-fields">
                  <label>名称{nodeCell(selectedNode, "label", selectedNode.data.label)}</label>
                  {["tank", "udm", "asm1"].includes(selectedNode.type) && (
                    <label>初始容积 (m³){nodeCell(selectedNode, "volume", selectedNode.data.volume)}</label>
                  )}
                  {supportsVolumeMode(selectedNode.type, model.model_family) && <label>容积模式{volumeModeSelect(selectedNode)}</label>}
                  <label>
                    分区
                    <NodeZoneSelect
                      id={selectedNode.id}
                      label={selectedName}
                      zones={zones}
                      disabled={pending}
                      mutate={mutate}
                      onCreated={(id) => {
                        select(null);
                        setZoneId(id);
                        setFocusLabel("分区 " + id + " 名称");
                      }}
                    />
                  </label>
                  {keys.map((k) => (
                    <label key={k}>
                      {k} ({componentUnit(g, k) || "单位未指定"})
                      {nodeCell(selectedNode, "concentration", ownValue(selectedNode.data, k), k)}
                    </label>
                  ))}
                </div>
                <NodeLinks
                  node={selectedNode}
                  edges={g.edges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)}
                  name={nodeName}
                  disabled={pending}
                  start={(kind) => {
                    select({ type: "node", id: selectedNode.id });
                    setPick({ from: selectedNode.id, kind });
                  }}
                  open={(id) => select({ type: "edge", id })}
                />
                <div className="aw-inspector-actions">
                  <Button variant="ghost" size="sm" data-danger disabled={pending} aria-label="删除所选" onClick={remove}>
                    删除
                  </Button>
                </div>
              </CanvasInspector>
            )}
            {!dataOpen && !pick && selectedEdge && (
              <CanvasInspector
                kind={selectedEdge.data?.kind === "transfer" ? "传质边" : words.flow + "边"}
                title={nodeName(selectedEdge.source) + " → " + nodeName(selectedEdge.target)}
                id={selectedEdge.id}
                onClose={() => select(null)}
              >
                {selectedEdge.data?.kind === "transfer" && selectedEdge.data.group && g.metadata?.transfer_groups?.[selectedEdge.data.group] ? (
                  <TransferInspector
                    unitsOf={k => componentMeasures(g,k)}
                    key={selectedEdge.id}
                    id={selectedEdge.id}
                    groupId={selectedEdge.data.group}
                    preview={topology => { void act("edit-preview", { ...base, topology }); }}
                    definition={g.metadata.transfer_groups[selectedEdge.data.group]}
                    parameters={selectedEdge.data.parameters ?? {}}
                    instances={g.edges.filter((e) => e.data?.group === selectedEdge.data?.group).map((e) => e.id)}
                    mutate={mutate}
                    revision={model.revision}
                  />
                ) : (
                  <div className="aw-edge-inspector">
                    {selectedEdge.data?.flow_rule && selectedEdge.data.flow_rule!=="fixed" ?
                      <p>{ruleLabelsOf(words)[selectedEdge.data.flow_rule]} · {initialFlows?.has(selectedEdge.id)?Number(initialFlows.get(selectedEdge.id)!.toFixed(4))+" m³/h（0 h）":"待预检"}</p> :
                      <label className="aw-rate-field">流量 (m³/h) {edgeField(selectedEdge, "flow_rate")}</label>}
                    {keys.length > 0 && <table aria-label="连接浓度变换">
                      <caption>边浓度 = a × 输入 + b</caption>
                      <thead><tr><th scope="col">组分</th><th scope="col">倍率 a</th><th scope="col">偏移量 b</th></tr></thead>
                      <tbody>{keys.map((key) => <tr key={key}>
                        <th scope="row">{key} <small>{componentUnit(g, key) || "未指定"}</small></th>
                        <td>{edgeField(selectedEdge, "a", key)}</td>
                        <td>{edgeField(selectedEdge, "b", key)}</td>
                      </tr>)}</tbody>
                    </table>}
                  </div>
                )}
                <div className="aw-inspector-actions">
                  <Button variant="ghost" size="sm" data-danger disabled={pending} aria-label="删除所选" onClick={remove}>
                    删除
                  </Button>
                </div>
              </CanvasInspector>
            )}
          </CanvasActions.Provider>
        </ReactFlowProvider>
        <RunPanel
          authorizationRevision={state.authorization_revision}
          capacity={state.capacity}
          locateNode={(id, component) => {
            setPick(null);
            select({type:"node", id});
            setDataOpen(false);
            if (component && components(g).includes(component)) {
              setDataOpen(true);
              focusInitial({node:id, component});
            }
          }}
          repairInput={field => {
            if (field === "components") {
              select(null);
              setPick(null);
              setDataOpen(true);
              focusInitial("components");
              return;
            }
            const first = missingInputs[0];
            if (!first) return;
            select({ type: "node", id: first.node });
            setPick(null);
            setDataOpen(true);
            focusInitial(missingInputs.length === 1 ? {node:first.node, component:first.components[0]} : "missing");
          }}
          configureUdm={missingBinding && !needsInputs ? () => openUdm(missingBinding) : undefined}
          inspectBinding={openUdm}
          controls={runControls}
          model={model}
          generation={catalog.generation}
          request={runRequest}
          onResult={onResult}
          setup={setup}
          hasInspector={!dataOpen && !pick && !!(selectedNode || selectedEdge || transferDraft)}
          covered={dataOpen || (!!selectedUdm && !pick)}
          onSettingCommit={(key, value, rev) =>
            mutate({ kind: "setting", key, value }, rev)
          }
        />
      </div>
      </div>
      </section>
    </>
  );
}

/** Asks for the end of a connection started in the inspector; the canvas or the list picks it. */
function ConnectPicker({
  kind,
  from,
  targets,
  choose,
  cancel,
}: {
  kind: "hydraulic" | "transfer";
  from: string;
  targets: { id: string; label: string }[];
  choose: (id: string) => void;
  cancel: () => void;
}) {
  const words = useWords();
  return (
    <div className="aw-connect-picker" role="status" data-dsh-control>
      <span>
        {kind === "hydraulic" ? words.flow + "连线" : "传质边"}：{from} → 点选终点
      </span>
      <select aria-label="选择终点" value="" onChange={(e) => e.target.value && choose(e.target.value)} disabled={!targets.length}>
        <option value="">{targets.length ? "或选择…" : "没有可连的节点"}</option>
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      <button type="button" onClick={cancel}>
        取消
      </button>
    </div>
  );
}

/** A node's connections: start a new one, or open one it already has. */
function NodeLinks({
  node,
  edges,
  name,
  disabled,
  start,
  open,
}: {
  node: GraphNode;
  edges: GraphEdge[];
  name: (id: string) => string;
  disabled: boolean;
  start: (kind: "hydraulic" | "transfer") => void;
  open: (id: string) => void;
}) {
  const internal = !["input", "output"].includes(node.type);
  const words = useWords();
  return (
    <div className="aw-node-links">
      <div className="aw-node-links-head">
        <span>连接</span>
        {node.type !== "output" && (
          <Button data-dsh-control variant="outline" size="sm" disabled={disabled} onClick={() => start("hydraulic")}>
            {words.flow}连线 →
          </Button>
        )}
        {internal && (
          <Button data-dsh-control variant="outline" size="sm" disabled={disabled} onClick={() => start("transfer")}>
            传质边 →
          </Button>
        )}
      </div>
      {edges.length > 0 && (
        <ul>
          {edges.map((e) => {
            const out = e.source === node.id;
            const flow = ownValue(e.data, "flow_rate");
            return (
              <li key={e.id}>
                <button type="button" onClick={() => open(e.id)}>
                  {out ? "→ " : "← "}
                  {name(out ? e.target : e.source)}
                </button>
                <span>{e.data?.kind === "transfer" ? "传质" : e.data?.flow_rule && e.data.flow_rule!=="fixed" ? ruleLabelsOf(words)[e.data.flow_rule] : flow == null || flow === "" ? "流量未填" : flow + " m³/h"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
