import CapacityReadout, {type Capacity} from "./CapacityReadout";
import React, { useEffect } from "react";
import clsx from "clsx";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import glass from "./liquidGlass.module.css";
import css from "./ProposalCard.module.css";
import { CloseButton, ProposalActions, StatusPill, ended, roomProps, useRemaining, type ProposalDecision, type Room } from "./ProposalCard";

type NodePreview = { id: string; type: string; label: string; volume?: number | null; position?: { x: number; y: number } };
type EdgePreview = { id: string; source: string; target: string; kind: string };
export type ProjectAction = "create" | "select" | "rename" | "duplicate" | "archive" | "restore" | "restore_file";

const ACTION: Record<ProjectAction, { did: string; confirm: string }> = {
  create: { did: "新建", confirm: "确认新建并切换" },
  select: { did: "切换到", confirm: "确认切换项目" },
  rename: { did: "重命名为", confirm: "确认重命名" },
  duplicate: { did: "复制为", confirm: "确认复制并切换" },
  archive: { did: "归档", confirm: "确认归档" },
  restore: { did: "恢复", confirm: "确认恢复" },
  restore_file: { did: "恢复副本", confirm: "确认恢复副本" },
};

function actionMeta(action: ProjectAction, target?: string) {
  if (action === "restore_file") return "从备份恢复为新项目并切换";
  if (action === "create") return "新建副本并切换";
  if (action === "select") return "切换项目";
  if (action === "rename") return "重命名「" + target + "」";
  if (action === "duplicate") return "复制「" + target + "」并切换";
  return action === "archive" ? "移出项目列表，文件保留" : "放回项目列表";
}

export interface ProjectPreview {
  backup?: { filename:string; source:string; revision:number; model_family:string; project_id:string;
    created_at?:string; results:number; runs:number; scenarios:number; drafts:number; sha256:string };
  capacity?: Capacity;
  name: string;
  bsm1_open_steady: boolean;
  bsm1_example?: boolean;
  nodes: NodePreview[];
  edges: EdgePreview[];
}

const PIPE = "color-mix(in srgb, var(--dsw-alias-state-business-primary, Highlight) 45%, transparent)";
const KIND: Record<string, string> = {
  input: "var(--dsw-alias-state-warn-primary, orange)",
  output: "var(--dsw-alias-state-business-primary, LinkText)",
  udm: "var(--dsw-alias-state-done-primary, purple)",
  asm1: "var(--dsw-alias-state-success-primary, green)",
  tank: "var(--dsw-alias-label-tertiary, GrayText)",
};

function Box({ x, y, w, h, type, label }: { x: number; y: number; w: number; h: number; type: string; label: string }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={6} fill="var(--dsw-alias-bg-layer-1, Canvas)" stroke="var(--dsw-alias-border-l3, GrayText)" />
      <rect x={x + 4} y={y + 6} width={3} height={h - 12} rx={1.5} fill={KIND[type] ?? KIND.tank} />
      <text x={x + w / 2 + 3} y={y + h / 2 + 4} textAnchor="middle">
        {label.length > 8 ? label.slice(0, 7) + "…" : label}
      </text>
    </g>
  );
}

/** The standard five-pool BSM1 flow with its ten-layer clarifier and both recycles. */
function Bsm1Plan({ graph }: { graph: ProjectPreview }) {
  const reactors = graph.nodes.filter((n) => n.type === "udm" || n.type === "asm1");
  const layers = graph.nodes.filter((n) => n.type === "tank");
  const feed = graph.edges.find((e) => e.id === "clarifier_feed")?.target;
  const zone = (n: NodePreview) => n.label.slice(n.id.length).trim().replace(/池\d+$/, "");
  const x0 = 50, gap = 58, pw = 48, y = 60;
  const cx = x0 + reactors.length * gap + 2,
    last = x0 + (reactors.length - 1) * gap + pw;
  const zones: { name: string; from: number; to: number }[] = [];
  reactors.forEach((n, i) => {
    const z = zone(n);
    if (zones.at(-1)?.name === z) zones.at(-1)!.to = i;
    else zones.push({ name: z, from: i, to: i });
  });
  const lw = 44, lh = 5.5, ly = (i: number) => 24 + i * 7;
  return (
    <div className={css.plan}>
      <svg viewBox={`0 0 ${cx + 92} 136`} role="img" aria-label={`${reactors.length} 个反应池串联，接 ${layers.length} 层二沉池；内回流与污泥回流回到第一池`}>
        {zones.map((z) => (
          <text key={z.name + z.from} className={css.muted} x={x0 + ((z.from + z.to) / 2) * gap + pw / 2} y={34} textAnchor="middle">
            {z.name}
          </text>
        ))}
        <Box x={4} y={y - 12} w={36} h={24} type="input" label="进水" />
        <path d={`M40 ${y}H${x0}`} stroke={PIPE} strokeWidth={3} />
        {reactors.map((n, i) => (
          <g key={n.id}>
            {i > 0 && <path d={`M${x0 + (i - 1) * gap + pw} ${y}H${x0 + i * gap}`} stroke={PIPE} strokeWidth={3} />}
            <Box x={x0 + i * gap} y={y - 15} w={pw} h={30} type={n.type} label={n.id} />
          </g>
        ))}
        <path d={`M${last} ${y}H${cx}`} stroke={PIPE} strokeWidth={3} />
        {layers.map((n, i) => (
          <rect
            key={n.id}
            x={cx}
            y={ly(i)}
            width={lw}
            height={lh}
            rx={1.5}
            fill={n.id === feed ? "var(--dsw-alias-state-business-primary, Highlight)" : "var(--dsw-alias-bg-layer-1, Canvas)"}
            stroke="var(--dsw-alias-border-l3, GrayText)"
            strokeWidth={0.6}
          />
        ))}
        <text className={css.muted} x={cx + lw / 2} y={16} textAnchor="middle">
          二沉池 {layers.length} 层
        </text>
        <path d={`M${cx + lw} 27H${cx + lw + 12}`} stroke={PIPE} strokeWidth={3} />
        <text x={cx + lw + 16} y={31}>出水</text>
        <path d={`M${cx + lw} ${ly(layers.length - 1) + 3}H${cx + lw + 12}`} stroke={KIND.tank} strokeWidth={2} />
        <text className={css.muted} x={cx + lw + 16} y={ly(layers.length - 1) + 7}>排泥</text>
        <path
          d={`M${last - 24} ${y + 15}C${last - 24} ${y + 46},${x0 + 24} ${y + 46},${x0 + 24} ${y + 15}`}
          fill="none"
          stroke="var(--dsw-alias-state-business-primary, Highlight)"
          strokeWidth={1.6}
          strokeDasharray="5 4"
        />
        <text x={(last + x0) / 2} y={y + 42} textAnchor="middle">
          内回流 {reactors.at(-1)?.id} → {reactors[0]?.id}
        </text>
        <path
          d={`M${cx + lw / 2} ${ly(layers.length - 1) + lh}V124H${x0 - 6}V${y + 6}H${x0}`}
          fill="none"
          stroke={KIND.tank}
          strokeWidth={1.6}
          strokeDasharray="5 4"
        />
        <text x={(x0 + cx) / 2 + 60} y={120} textAnchor="middle">
          污泥回流
        </text>
      </svg>
    </div>
  );
}

/** Preserve physical rows and columns of the clarifier examples. Only
 * hydraulic edges carry water, including the countercurrent sludge flow. */
function ClarifierPlan({ graph }: { graph: ProjectPreview }) {
  const axis = (key: "x" | "y") => [...new Set(graph.nodes.map(n => n.position![key]))].sort((a, b) => a - b);
  const xs = axis("x"), ys = axis("y");
  const column = xs.length === 3, col = column ? 156 : 86, row = column ? 28 : 46;
  const w = column ? 78 : 68, h = column ? 18 : 28;
  const at = new Map(graph.nodes.map(n => [n.id, {
    x: 46 + xs.indexOf(n.position!.x) * col, y: row / 2 + ys.indexOf(n.position!.y) * row,
  }]));
  return (
    <div className={css.plan}>
      <svg viewBox={`0 0 ${92 + col * (xs.length - 1)} ${row * ys.length}`} role="img" aria-label={graph.name + "水流方向"}>
        {graph.edges.filter(e => e.kind !== "transfer").map(e => {
          const a = at.get(e.source)!, b = at.get(e.target)!;
          const dx = b.x - a.x, dy = b.y - a.y;
          const end = Math.hypot(dx, dy) - (dx ? w : h) / 2 - 1;
          return <g key={e.id} transform={`translate(${a.x} ${a.y}) rotate(${Math.atan2(dy, dx) * 180 / Math.PI})`} fill={PIPE}>
            <path d={`M0 0H${end - 5}`} stroke={PIPE} strokeWidth={3} />
            <path d={`M${end} 0l-6 -4v8Z`} />
          </g>;
        })}
        {graph.nodes.map(n => {
          const center = at.get(n.id)!;
          return <Box key={n.id} x={center.x - w / 2} y={center.y - h / 2} w={w} h={h} type={n.type} label={n.label} />;
        })}
      </svg>
    </div>
  );
}

/** Any other project: nodes in columns by their distance from the inlets, return flows below. */
function GraphPlan({ graph }: { graph: ProjectPreview }) {
  const flow = graph.edges.filter((e) => e.kind !== "transfer");
  const rank = new Map<string, number>(graph.nodes.filter((n) => n.type === "input").map((n) => [n.id, 0]));
  if (!rank.size && graph.nodes[0]) rank.set(graph.nodes[0].id, 0);
  for (let pass = 0; pass < graph.nodes.length; pass++)
    for (const e of flow) {
      const r = rank.get(e.source);
      if (r !== undefined && !rank.has(e.target)) rank.set(e.target, r + 1);
    }
  let next = Math.max(0, ...rank.values()) + 1;
  for (const n of graph.nodes) if (!rank.has(n.id)) rank.set(n.id, next++);
  const columns: NodePreview[][] = [];
  for (const n of graph.nodes) (columns[rank.get(n.id)!] ??= []).push(n);
  const filled = columns.filter(Boolean);
  const w = 64, h = 26, cw = 84, rh = 36, top = 10;
  const rows = Math.max(...filled.map((c) => c.length));
  const at = new Map<string, { x: number; y: number }>();
  filled.forEach((col, ci) =>
    col.forEach((n, ri) => at.set(n.id, { x: 10 + ci * cw, y: top + ((rows - col.length) * rh) / 2 + ri * rh })),
  );
  const back = flow.filter((e) => (at.get(e.target)?.x ?? 0) <= (at.get(e.source)?.x ?? 0));
  const height = top + rows * rh + (back.length ? 22 : 0);
  const bottom = top + rows * rh - 6;
  return (
    <div className={css.plan}>
      <svg viewBox={`0 0 ${20 + filled.length * cw - (cw - w)} ${height}`} role="img" aria-label={graph.nodes.map((n) => n.label).join("、")}>
        {flow.map((e) => {
          const s = at.get(e.source),
            t = at.get(e.target);
          if (!s || !t) return null;
          if (back.includes(e))
            return (
              <path
                key={e.id}
                d={`M${s.x + w / 2} ${s.y + h}V${bottom + 12}H${t.x + w / 2}V${t.y + h}`}
                fill="none"
                stroke={PIPE}
                strokeWidth={1.6}
                strokeDasharray="5 4"
              />
            );
          return <path key={e.id} d={`M${s.x + w} ${s.y + h / 2}C${(s.x + w + t.x) / 2} ${s.y + h / 2},${(s.x + w + t.x) / 2} ${t.y + h / 2},${t.x} ${t.y + h / 2}`} fill="none" stroke={PIPE} strokeWidth={3} />;
        })}
        {graph.nodes.map((n) => {
          const p = at.get(n.id)!;
          return <Box key={n.id} x={p.x} y={p.y} w={w} h={h} type={n.type} label={n.label} />;
        })}
      </svg>
    </div>
  );
}

/** An agent's preview of a new or another project; the canvas switches only after confirmation. */
export default function ProjectReview({
  graph,
  action,
  targetName,
  fromChat,
  source,
  revision,
  status,
  expiresAt,
  busy,
  decide,
  retry,
  onDismiss,
  room,
}: {
  graph: ProjectPreview;
  action: ProjectAction;
  targetName?: string;
  fromChat: boolean;
  source: string;
  revision: number;
  status: string;
  expiresAt?: number;
  busy: boolean;
  decide: (decision: ProposalDecision) => void;
  retry: () => void;
  onDismiss: () => void;
  room?: Room;
}) {
  const remaining = useRemaining(status === "pending" ? expiresAt : undefined);
  useEffect(() => {
    if (status !== "rejected") return;
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [status]);
  if (status === "rejected")
    return (
      <div className={clsx(glass.sheet, css.toast)} role="status" data-dsh-control data-aw-toast data-beside={room?.beside || undefined}>
        <StatusPill tone="plain">已拒绝</StatusPill>
        <span className={css.toastText}>{ACTION[action].did + " " + graph.name}</span>
        <CloseButton label="关闭提示" onClick={onDismiss} />
      </div>
    );
  const pending = status === "pending";
  const again = status === "stale" || status === "expired";
  const flow = graph.edges.filter((e) => e.kind !== "transfer");
  const showPlant = graph.bsm1_open_steady || graph.bsm1_example;
  const recycles = showPlant ? graph.edges.filter((e) => ["internal", "RAS"].includes(e.id)).length : 0;
  return (
    <section
      className={clsx(glass.sheet, css.card)}
      role="region"
      aria-label="项目操作预览"
      data-backup={graph.backup ? "true" : undefined}
      data-dsh-control
      {...roomProps(room)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !pending) {
          e.stopPropagation();
          onDismiss();
        }
      }}
    >
      <header className={css.head}>
        <div className={css.heading}>
          <h2 className={css.title}>
            {graph.name}
            {graph.bsm1_open_steady && <StatusPill tone="plain">开环稳态</StatusPill>}
            {pending ? <StatusPill tone="pending">待确认</StatusPill> : <StatusPill tone="bad">{ended[status] ?? status}</StatusPill>}
          </h2>
          <p className={css.meta}>
            {actionMeta(action, targetName)} · 当前为{source}（修订 {revision}）
          </p>
        </div>
        {!pending && <CloseButton label="关闭预览" onClick={onDismiss} />}
      </header>
      <div className={css.body}>
        {graph.backup && <>
          <p className={css.note} style={{overflowWrap:"anywhere"}}>
            {graph.backup.filename} · {graph.backup.source} · {graph.backup.model_family === "material_balance"
              ? "物料衡算" : graph.backup.model_family === "bsm1_open_steady" ? "BSM1 开环稳态" : graph.backup.model_family.toUpperCase()} · 修订 {graph.backup.revision}
            {graph.backup.created_at && <> · {new Date(graph.backup.created_at).toLocaleString()}</>}
            <br/>源项目 {graph.backup.project_id}
            <br/><span title={graph.backup.sha256}>SHA-256 {graph.backup.sha256.slice(0,16)}…</span>
          </p>
          <p className={css.facts}>
            <span><b>{graph.backup.drafts}</b> 份草稿</span>
            <span><b>{graph.backup.scenarios}</b> 个命名工况</span>
            <span><b>{graph.backup.runs}</b> 条运行记录</span>
            <span><b>{graph.backup.results}</b> 份已核验结果</span>
          </p>
          <p className={css.note}>仅宿主所有者可确认。保留原项目和已有历史，草稿需重新校验。恢复后不会启动计算。</p>
        </>}
        {graph.capacity && <CapacityReadout value={graph.capacity}/>}
        {showPlant ? <Bsm1Plan graph={graph} /> : graph.nodes.length > 0 && graph.nodes.length <= 16 &&
          (graph.nodes.every(n => n.position) ? <ClarifierPlan graph={graph} /> : <GraphPlan graph={graph} />)}
        <p className={css.facts}>
          {showPlant ? (
            <>
              <span>
                <b>{graph.nodes.filter((n) => n.type === "udm" || n.type === "asm1").length}</b> 个反应池
              </span>
              <span>
                <b>{graph.nodes.filter((n) => n.type === "tank").length}</b> 层二沉池
              </span>
              <span>
                <b>{recycles}</b> 条回流
              </span>
              <span>{graph.bsm1_example ? "可编辑 UDM 开环示例" : "支持开环稳态预检"}</span>
            </>
          ) : (
            <>
              <span>
                <b>{graph.nodes.length}</b> 个节点
              </span>
              <span>
                <b>{flow.length}</b> 条连线
              </span>
              {flow.length < graph.edges.length && (
                <span>
                  <b>{graph.edges.length - flow.length}</b> 条传质边
                </span>
              )}
            </>
          )}
        </p>
        {again && (
          <p className={css.note}>
            {status === "stale" ? "项目已变化" : "预览已过期"}，当前仍是{source}。重新预览后再确认。
          </p>
        )}
      </div>
      {(pending || again) && (
        <footer className={css.foot}>
          <span className={css.meta}>{remaining}</span>
          {pending ? (
            <ProposalActions fromChat={fromChat} busy={busy} decide={decide}
              confirmLabel={ACTION[action].confirm} />
          ) : (
            <Button variant="primary" size="sm" disabled={busy} onClick={retry}>
              {graph.backup ? "重新选择备份" : "重新预览"}
            </Button>
          )}
        </footer>
      )}
    </section>
  );
}
