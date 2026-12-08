// Inspector contents for canvas zones: a selected zone, several selected nodes, or one node's zone.
// Every change is a direct edit saved as a revision; none of it changes a run's input.
import React, { useId, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { Cell } from "./upstream/DataPanel";
import type { Zone } from "./canvasGraph";
import css from "./ZonePanel.module.css";

type Mutate = (operation: Record<string, unknown>, rev?: number) => Promise<unknown>;
const colors = [
  ["neutral", "灰"],
  ["blue", "蓝"],
  ["green", "绿"],
  ["amber", "橙"],
  ["violet", "紫"],
] as const;

export const newZoneId = () => "zone_" + crypto.randomUUID().slice(0, 8);
/** The next free default name, 分区 1, 分区 2, … */
export function nextZoneName(zones: Zone[]) {
  let n = zones.length + 1;
  while (zones.some((z) => z.label === "分区 " + n)) n++;
  return "分区 " + n;
}
/** A colour the canvas does not use yet, so a new zone stands apart. */
const freeColor = (zones: Zone[]) => colors.find(([c]) => c !== "neutral" && !zones.some((z) => z.color === c))?.[0] ?? "neutral";

export function ZoneEditor({
  zone,
  names,
  revision,
  disabled,
  mutate,
  onDissolve,
  onSelectNode,
}: {
  zone: Zone;
  names: (id: string) => string;
  revision: number;
  disabled: boolean;
  mutate: Mutate;
  onDissolve: () => void;
  onSelectNode: (id: string) => void;
}) {
  const legend = useId();
  return (
    <>
      <div className="aw-inspector-fields">
        <label>
          名称
          <Cell
            label={"分区 " + zone.id + " 名称"}
            value={zone.label}
            revision={revision}
            onCommit={(value: unknown, rev: number) => mutate({ kind: "set_zone", ...zone, label: String(value ?? "") }, rev)}
          />
        </label>
        <div className={css.field} role="radiogroup" aria-labelledby={legend}>
          <span id={legend}>颜色</span>
          <div className={css.swatches}>
            {colors.map(([c, name]) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={zone.color === c}
                aria-label={name}
                title={name}
                data-color={c}
                className={css.swatch}
                disabled={disabled}
                onClick={() => zone.color !== c && void mutate({ kind: "set_zone", ...zone, color: c })}
              />
            ))}
          </div>
        </div>
        <div className={css.field}>
          <span>节点</span>
          <ul className={css.members}>
            {zone.node_ids.map((id) => (
              <li key={id}>
                <button type="button" onClick={() => onSelectNode(id)}>
                  {names(id)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="aw-inspector-actions">
        <Button size="sm" data-danger="" disabled={disabled} onClick={onDissolve}>
          解散分区
        </Button>
      </div>
    </>
  );
}

/** Several selected nodes: group them in a new zone, add them to one, or take them out. */
export function GroupZoneActions({
  ids,
  zones,
  disabled,
  mutate,
  onCreated,
}: {
  ids: string[];
  zones: Zone[];
  disabled: boolean;
  mutate: Mutate;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState(() => nextZoneName(zones));
  const others = zones.filter((z) => !ids.every((id) => z.node_ids.includes(id)));
  const inZones = zones.some((z) => z.node_ids.some((id) => ids.includes(id)));
  async function create(e: React.FormEvent) {
    e.preventDefault();
    const label = name.trim();
    if (!label) return;
    const id = newZoneId();
    if (await mutate({ kind: "set_zone", id, label, color: freeColor(zones), node_ids: ids })) onCreated(id);
  }
  return (
    <>
      <form className={css.create} onSubmit={create}>
        <input className={css.grow} aria-label="新分区名称" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} disabled={disabled} />
        <Button type="submit" size="sm" variant="primary" disabled={disabled || !name.trim()}>
          新建分区
        </Button>
      </form>
      {(others.length > 0 || inZones) && (
        <div className="aw-inspector-fields">
          {others.length > 0 && (
            <label>
              并入分区
              <select
                value=""
                disabled={disabled}
                onChange={(e) => {
                  const z = zones.find((x) => x.id === e.target.value);
                  if (z) void mutate({ kind: "set_zone", ...z, node_ids: [...new Set([...z.node_ids, ...ids])] });
                }}
              >
                <option value="" disabled>
                  选择分区
                </option>
                {others.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {inZones && (
            <div className="aw-inspector-actions">
              <Button size="sm" variant="outline" disabled={disabled} onClick={() => void mutate({ kind: "leave_zones", node_ids: ids })}>
                移出分区
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** One node's zone in its inspector. */
export function NodeZoneSelect({
  id,
  label,
  zones,
  disabled,
  mutate,
  onCreated,
}: {
  id: string;
  label: string;
  zones: Zone[];
  disabled: boolean;
  mutate: Mutate;
  onCreated: (id: string) => void;
}) {
  const current = zones.find((z) => z.node_ids.includes(id));
  return (
    <select
      aria-label={label + " 分区"}
      value={current?.id ?? ""}
      disabled={disabled}
      onChange={async (e) => {
        const value = e.target.value;
        if (value === "__new") {
          const zone = newZoneId();
          if (await mutate({ kind: "set_zone", id: zone, label: nextZoneName(zones), color: freeColor(zones), node_ids: [id] })) onCreated(zone);
        } else if (!value) void mutate({ kind: "leave_zones", node_ids: [id] });
        else {
          const z = zones.find((x) => x.id === value);
          if (z) void mutate({ kind: "set_zone", ...z, node_ids: [...z.node_ids, id] });
        }
      }}
    >
      <option value="">无</option>
      {zones.map((z) => (
        <option key={z.id} value={z.id}>
          {z.label}
        </option>
      ))}
      <option value="__new">新建分区…</option>
    </select>
  );
}
