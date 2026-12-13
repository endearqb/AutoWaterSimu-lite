// AutoWaterSimu FlowCanvas, adapted for DSH to frame routed edges and readings.
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type ReactFlowProps,
  type XYPosition,
  type Viewport,
  getViewportForBounds,
  ReactFlow,
  useReactFlow,
} from "@xyflow/react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import "@xyflow/react/dist/style.css";
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";

import EditableEdge from "./EditableEdge";
import { drawingBounds } from "../flowGeometry";
import { EdgeFocusContext, EdgeHoverContext, HoverContext, type HoveredEdge } from "./hoverContext";
import css from "./FlowCanvas.module.css";

const FLOW_GRID_SIZE = 20;
const NODE_HOVER_PAD_PX = 16;
const MIN_ZOOM = 0.1;

const edgeTypes: EdgeTypes = { editable: EditableEdge };
// Measure the visible bars on fit. Their heights change with the sidebar width,
// the selected view and whether a run has results. Ignore hidden model/result tabs.
function fitPadding(el: HTMLDivElement, margin: number) {
  const canvas = el.getBoundingClientRect();
  const workspace = el.closest(".aw-workspace");
  const visibleBar = (side: "top" | "bottom") =>
    [...(workspace?.querySelectorAll(`[data-aw-fit="${side}"]`) ?? [])]
      .map(bar => bar.getBoundingClientRect()).find(r => r.height > 0);
  const top = visibleBar("top"), bottom = visibleBar("bottom");
  const inset = (pixels: number) =>
    `${Math.min(Math.ceil(Math.max(0, pixels)) + 12, Math.floor(canvas.height * 0.4))}px` as const;
  const narrow = el.clientWidth <= 560;
  const controls = narrow && el.querySelector(".react-flow__controls");
  return {
    top: inset(top ? top.bottom - canvas.top : 0),
    bottom: inset(bottom ? canvas.bottom - bottom.top : 0),
    left: controls ? `${Math.ceil(controls.getBoundingClientRect().right - canvas.left + 6)}px` as const : margin,
    right: narrow ? "12px" : margin,
  } as const;
}
function nodeBoundsHeight(nodes: Node[]) {
  let y0 = Infinity, y1 = -Infinity;
  for (const n of nodes) {
    y0 = Math.min(y0, n.position.y);
    y1 = Math.max(y1, n.position.y + (n.measured?.height ?? 0));
  }
  return nodes.length ? y1 - y0 : 0;
}
interface FlowStore extends Pick<ReactFlowProps,
  "onConnect" | "onNodeDragStop" | "onNodeDragStart" |
  "viewport" | "onNodesChange" | "onEdgesChange"
> {
  nodes: Node[];
  edges: Edge[];
  onMoveEnd(viewport: Viewport): void;
  addAt(type: string, position: XYPosition): void;
  /** additive: Shift, Ctrl or ⌘ was held, adding the node to a multiple selection. */
  setSelectedNode(node: Node | null, additive?: boolean): void;
  setSelectedEdge(edge: Edge | null): void;
  onKeyDown(event: KeyboardEvent): void;
  /** Result canvas: nothing moves, connects or drops; selection opens a card instead. */
  readOnly?: boolean;
  /** Width the side card takes from the right edge of the canvas. */
  cardWidth?: number;
  /** Height a sheet takes from the bottom of the canvas (the UDM model); 0 when none. */
  sheetHeight?: number;
  /** A card over the top of the canvas, such as a model proposal: each new key fits the whole
   *  diagram into the space below the card's bottom edge (`top`, in pixels from the canvas top). */
  frame?: { key: string; top: number } | null;
  /** Drawn in flow coordinates behind the edges, such as canvas zones. */
  underlay?: React.ReactNode;
}
/** The smallest zoom at which a node's reading stays legible beside an open card. */
const READABLE_ZOOM = 0.62;
interface FlowCanvasProps {
  nodeTypes: NodeTypes;
  store: () => FlowStore;
}
const FlowCanvas = ({ nodeTypes, store }: FlowCanvasProps) => {
  const { screenToFlowPosition, getInternalNode, getViewport, setViewport, getNodes, getNodesBounds } = useReactFlow();
  const container = useRef<HTMLDivElement>(null);
  const viewportGesture = useRef(false);
  // Moves the canvas makes on its own (fit, keep-selection-visible) are never saved, even if
  // a key or pointer event lands while their animation runs.
  const programmatic = useRef(false);
  function moveProgrammatically(move: () => Promise<unknown>) {
    programmatic.current = true;
    viewportGesture.current = false;
    void move().finally(() => setTimeout(() => (programmatic.current = false), 50));
  }
  const {
    onConnect,
    onMoveEnd,
    onNodeDragStop,
    onNodeDragStart,
    addAt,
    viewport,
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    setSelectedNode,
    setSelectedEdge,
    onKeyDown,
    readOnly = false,
    cardWidth = 364,
    sheetHeight = 0,
    frame = null,
    underlay = null,
  } = store();

  // React Flow may blur a clicked node on the next frame, leaving focus on <body>. Canvas keys
  // therefore apply while focus is inside the canvas, or on <body> after a pointer press here.
  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;
  useEffect(() => {
    let pointerInside = false;
    const onPointerDown = (e: PointerEvent) => {
      pointerInside = !!container.current?.contains(e.target as HTMLElement);
    };
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const inside = !!active && !!container.current?.contains(active);
      if (inside || ((!active || active === document.body) && pointerInside)) keyHandler.current(e);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const boundsForFit = useCallback((el: HTMLDivElement) => {
    const shown = getNodes().filter(n => !n.hidden);
    return shown.length ? drawingBounds(el, getNodesBounds(shown)) : null;
  }, [getNodes, getNodesBounds]);

  // Fit once the canvas settles (the sidebar animates open) when no viewport was saved, and
  // refit when the width later changes markedly, e.g. entering or leaving full screen.
  // Programmatic moves are not saved, so this never creates a revision.
  const savedViewport = useRef(!!viewport);
  // Counts automatic fits so the selected node is brought back clear of the card after each one.
  const [fits, setFits] = useState(0);
  // While a result view is the last automatic fit, a diagram that grows or shrinks markedly afterwards
  // (result readings arriving and stretching rows apart) is fitted again; a user move stops this.
  const autoView = useRef(false);
  const fittedHeight = useRef(0);
  const refit = useRef<() => void>(() => {});
  const diagramHeight = Math.round(nodeBoundsHeight(nodes) / 8) * 8;
  useEffect(() => {
    if (!readOnly || !autoView.current || !fittedHeight.current || !diagramHeight) return;
    if (Math.abs(diagramHeight - fittedHeight.current) / fittedHeight.current > 0.1) refit.current();
  }, [diagramHeight, readOnly]);
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const mountedAt = performance.now();
    let base = 0, height = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const fit = () =>
      moveProgrammatically(async () => {
        const bounds = boundsForFit(el);
        if (!bounds) return;
        const padding = fitPadding(el, 0.16);
        const v = getViewportForBounds(bounds, el.clientWidth, el.clientHeight, MIN_ZOOM, 1, padding);
        await setViewport(v);
        autoView.current = true;
        fittedHeight.current = nodeBoundsHeight(getNodes());
        setFits((n) => n + 1);
      });
    refit.current = fit;
    const settle = () => {
      const next = el.clientWidth;
      if (!next || !el.clientHeight) return;
      const shrinking = next < base || el.clientHeight < height;
      height = el.clientHeight;
      if (!base) {
        base = next;
        if (!savedViewport.current) fit();
      } else if ((autoView.current && shrinking) || Math.abs(next - base) / base > 0.15) {
        // Even a small reduction can clip the last outlet in an auto-fitted narrow sidebar.
        base = next;
        fit();
      }
    };
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(settle, Math.max(200, 700 - (performance.now() - mountedAt)));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [boundsForFit, getNodes, setViewport]);

  // Frame a proposal: the diagram, with what it would add, fits below the card announcing it.
  // Wait for proposed nodes to be measured first. The move is programmatic and never saved.
  const frameKey = frame?.key ?? "";
  const frameTop = useRef(0);
  frameTop.current = frame?.top ?? 0;
  useEffect(() => {
    const el = container.current;
    if (!frameKey || !el) return;
    const timer = setTimeout(() => {
      const b = boundsForFit(el);
      if (!b) return;
      const W = el.clientWidth,
        H = el.clientHeight,
        top = Math.min(frameTop.current + 24, H * 0.6),
        // Leave the run bar at the bottom and a margin at the sides.
        room = { w: W - 48, h: H - top - 96 };
      const zoom = Math.max(MIN_ZOOM, Math.min(1, room.w / Math.max(b.width, 1), room.h / Math.max(b.height, 1)));
      const cx = b.x + b.width / 2,
        cy = b.y + b.height / 2;
      moveProgrammatically(() => setViewport({ x: W / 2 - cx * zoom, y: top + Math.max(room.h, 0) / 2 - cy * zoom, zoom }, { duration: 200 }));
    }, 160);
    return () => clearTimeout(timer);
  }, [frameKey, boundsForFit, setViewport]);

  // Keep the selected node, or both ends of the selected edge, clear of the inspector: a bottom
  // sheet when the canvas is narrow, a side panel otherwise. The canvas moves only as far as
  // needed, so the rest of the diagram stays in view. Wait past a double-click so the object
  // does not move under it.
  const selectedId = nodes.find((n) => n.selected)?.id;
  const selectedEdge = edges.find((e) => e.selected);
  const selectedEnds = selectedId ? selectedId : selectedEdge ? selectedEdge.source + "\n" + selectedEdge.target : "";
  useEffect(() => {
    const el = container.current;
    if (!selectedEnds || !el) return;
    const timer = setTimeout(() => {
      const ends = selectedEnds.split("\n").map((id) => getInternalNode(id));
      if (ends.some((n) => !n)) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const n of ends) {
        const { x, y } = n!.internals.positionAbsolute;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + (n!.measured.width ?? 120));
        y1 = Math.max(y1, y + (n!.measured.height ?? 48));
      }
      const v = getViewport(),
        box = el.getBoundingClientRect(),
        w = x1 - x0,
        h = y1 - y0;
      const cx = x0 + w / 2,
        cy = y0 + h / 2;
      // A result card asks for a legible zoom as well as a clear view of the selection;
      // zooming keeps it where it is on screen.
      const zoom = readOnly ? Math.max(v.zoom, READABLE_ZOOM) : v.zoom;
      const sx = cx * v.zoom + v.x,
        sy = cy * v.zoom + v.y,
        hw = (w * zoom) / 2,
        hh = (h * zoom) / 2;
      const narrow = box.width < 640;
      const into = (at: number, half: number, lo: number, hi: number) =>
        hi - lo < 2 * half ? (lo + hi) / 2 : Math.min(Math.max(at, lo + half), hi - half);
      // A bottom sheet leaves the full width above it; a side panel leaves the left part.
      const below = sheetHeight > 0;
      const nx = into(sx, hw, 12, below || narrow ? box.width - 12 : box.width - cardWidth - 12),
        ny = into(sy, hh, 60, below ? box.height - sheetHeight - 24 : narrow ? box.height * 0.42 : box.height - 96);
      if (zoom === v.zoom && Math.abs(nx - sx) < 1 && Math.abs(ny - sy) < 1) return;
      moveProgrammatically(() => setViewport({ x: nx - cx * zoom, y: ny - cy * zoom, zoom }, { duration: 200 }));
    }, 320);
    return () => clearTimeout(timer);
  }, [selectedEnds, fits, getInternalNode, getViewport, setViewport, readOnly, cardWidth, sheetHeight]);

  function showEntireGraph() {
    // This command frames the diagram for inspection without writing a project edit.
    moveProgrammatically(async () => {
      const el = container.current;
      if (!el) return;
      const bounds = boundsForFit(el);
      if (!bounds) return;
      const padding = fitPadding(el, 0.18);
      const W = el.clientWidth,
        H = el.clientHeight,
        v = getViewportForBounds(bounds, W, H, MIN_ZOOM, 1.6, padding);
      // With a bottom sheet open, the diagram fits the band above it.
      if (sheetHeight > 0 && selectedEnds) {
        const k = Math.max(0.2, (H - sheetHeight - 84) / H);
        await setViewport({ x: k * v.x + ((1 - k) * W) / 2, y: k * v.y + 60, zoom: k * v.zoom });
        return;
      }
      // With a side card open, the diagram fits the space left of it rather than under it.
      const open = W >= 640 && !!selectedEnds;
      const k = open ? Math.max(0.3, (W - cardWidth - 12) / W) : 1;
      await setViewport({ x: k * v.x, y: k * v.y + ((1 - k) * H) / 2, zoom: k * v.zoom });
    });
  }

  // 处理节点点击事件
  const onNodeClick = (event: React.MouseEvent, node: Node) => {
    const currentNode = nodes.find((n: Node) => n.id === node.id);
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    setSelectedNode(currentNode || node, additive);
    // 选中节点时取消边的选择；加选时保留刚组成的多选。
    if (!additive) setSelectedEdge(null);
  };

  // 处理边点击事件
  const onEdgeClick = (_: React.MouseEvent, edge: Edge) => {
    const currentEdge = edges.find((e: Edge) => e.id === edge.id);
    setSelectedEdge(currentEdge || edge);
    setSelectedNode(null); // 选中边时取消节点的选择
  };

  // 处理画布点击事件（取消选择）
  const onPaneClick = () => {
    setSelectedNode(null);
    setSelectedEdge(null);
  };

  const rafLockRef = useRef(false);

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<HoveredEdge>(null);
  const [focusedEdge, setFocusedEdge] = useState<string | null>(null);

  const handleMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (rafLockRef.current) return;
    rafLockRef.current = true;
    requestAnimationFrame(() => {
      try {
        const x = e.clientX;
        const y = e.clientY;
        const nodesEls =
          container.current?.querySelectorAll<HTMLElement>(
            ".react-flow__node",
          ) ?? [];
        let found: string | null = null;
        for (const el of Array.from(nodesEls)) {
          const rect = el.getBoundingClientRect();
          const left = rect.left - NODE_HOVER_PAD_PX;
          const right = rect.right + NODE_HOVER_PAD_PX;
          const top = rect.top - NODE_HOVER_PAD_PX;
          const bottom = rect.bottom + NODE_HOVER_PAD_PX;
          if (x >= left && x <= right && y >= top && y <= bottom) {
            const id =
              el.getAttribute("data-id") || el.dataset?.id || null;
            found = id;
            break;
          }
        }
        setHoveredNodeId(found);
      } finally {
        rafLockRef.current = false;
      }
    });
  };

  const setPanning = (active: boolean) => {
    const host = container.current?.closest(".aw-canvas");
    if (!host) return;
    if (active) host.setAttribute("data-panning", "true");
    else host.removeAttribute("data-panning");
  };
  useEffect(() => {
    const host = container.current?.closest(".aw-canvas");
    return () => host?.removeAttribute("data-panning");
  }, []);

  return (
    <div
      ref={container}
      className={css.canvas}
      onPointerDownCapture={() => {
        viewportGesture.current = true;
      }}
      onWheelCapture={() => {
        viewportGesture.current = true;
      }}
      onKeyDownCapture={() => {
        viewportGesture.current = true;
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/aw-node"))
          e.preventDefault();
      }}
      onDrop={(e) => {
        const type = e.dataTransfer.getData("application/aw-node");
        if (type && !readOnly) {
          e.preventDefault();
          addAt(type, screenToFlowPosition({ x: e.clientX, y: e.clientY }));
        }
      }}
      onMouseMove={handleMouseMove}
      onFocusCapture={e => setFocusedEdge(e.target.closest(".react-flow__edge")?.getAttribute("data-id") ?? null)}
      onBlurCapture={() => setFocusedEdge(null)}
    >
      <HoverContext.Provider value={{ hoveredNodeId }}>
      <EdgeHoverContext.Provider value={hoveredEdge}>
      <EdgeFocusContext.Provider value={focusedEdge}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={onNodeClick}
          onEdgeClick={onEdgeClick}
          onPaneClick={onPaneClick}
          onEdgeMouseEnter={(_, edge) =>
            setHoveredEdge({
              id: edge.id,
              group: edge.data?.kind === "transfer" && typeof edge.data.group === "string" ? edge.data.group : null,
            })
          }
          onEdgeMouseLeave={() => setHoveredEdge(null)}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          onConnect={onConnect}
          onNodeDragStart={onNodeDragStart}
          onNodeDragStop={onNodeDragStop}
          onMoveStart={() => setPanning(true)}
          onMoveEnd={(event, view) => {
            setPanning(false);
            if (programmatic.current) return;
            if (event || viewportGesture.current) {
              viewportGesture.current = false;
              autoView.current = false;
              onMoveEnd(view);
            }
          }}
          defaultViewport={viewport}
          fitView={!viewport}
          fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          // 启用网格对齐功能
          snapToGrid={true}
          snapGrid={[FLOW_GRID_SIZE / 4, FLOW_GRID_SIZE / 4]}
          // 移动端优化配置
          minZoom={MIN_ZOOM}
          maxZoom={window.innerWidth > 768 ? 2 : 4} // 桌面端禁用放大，移动端允许放大
          panOnScroll={true}
          panOnDrag={true}
          zoomOnScroll={true}
          zoomOnPinch={true}
          zoomOnDoubleClick={window.innerWidth > 768} // 桌面端启用双击缩放，移动端禁用
          selectionOnDrag={!readOnly && window.innerWidth > 768} // 桌面端启用拖拽选择，移动端禁用
          // 触摸设备支持
          deleteKeyCode={null} // 桌面端启用键盘删除，移动端禁用
          multiSelectionKeyCode={window.innerWidth > 768 ? ["Meta", "Control"] : null} // 桌面端 ⌘ 或 Ctrl 多选，移动端禁用
          // EditableEdge draws its own bands, lines and arrow heads.
          defaultEdgeOptions={{ type: "editable" }}
        >
          {underlay}
          <Background
            variant={BackgroundVariant.Dots}
            gap={FLOW_GRID_SIZE}
            size={1}
          />
          <Controls position="bottom-left" showFitView={false}>
            <Tooltip label="适配全图" side="right">
              {/* ControlButton drops refs, which the host Tooltip needs to anchor its bubble. */}
              <button type="button" className="react-flow__controls-button" onClick={showEntireGraph} aria-label="适配全图">
                <svg viewBox="0 0 16 16" aria-hidden="true" className={css.strokeIcon}>
                  <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
                </svg>
              </button>
            </Tooltip>
          </Controls>
        </ReactFlow>
      </EdgeFocusContext.Provider>
      </EdgeHoverContext.Provider>
      </HoverContext.Provider>
    </div>
  );
};

export default FlowCanvas;
