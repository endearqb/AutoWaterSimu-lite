// Tabs that keep their names in a narrow card: those that do not fit move, in order, into a
// 「更多」 menu after the visible ones, and the selected tab always stays in the row. With `all`
// (the enlarged card) every tab is shown.
import { useLayoutEffect, useRef, useState } from "react";
import { Button, Menu, SegmentedTabs, type SegmentedTab } from "@deepseek-ai/dsh-client-ui-primitives";
import { useWidth } from "./resultFormat";
import css from "./OverflowTabs.module.css";

/** Room kept for the 「更多」 button beside the row. */
const moreWidth = 64;
/** A label not yet drawn: about one em per character plus the tab's padding. */
const estimate = (label: unknown) => (typeof label === "string" ? label.length * 13 + 18 : 64);

type Item<V extends string> = SegmentedTab<V>;

/**
 * The tabs drawn in the row and those moved to the menu. The row gives every tab an equal column,
 * so n tabs need n times the widest label among them.
 */
function split<V extends string>(items: readonly Item<V>[], value: V, room: number, size: (t: Item<V>) => number) {
  const need = (list: readonly Item<V>[]) => list.length * Math.max(...list.map(size));
  if (!room || need(items) <= room) return { shown: items, rest: [] as Item<V>[] };
  const budget = room - moreWidth;
  const keep = [items.find((t) => t.value === value) ?? items[0]];
  for (const t of items) {
    if (keep.includes(t)) continue;
    if (need([...keep, t]) > budget) break;
    keep.push(t);
  }
  return { shown: items.filter((t) => keep.includes(t)), rest: items.filter((t) => !keep.includes(t)) };
}

let canvas: CanvasRenderingContext2D | null = null;
/** A label's own width in the tab's bold font plus its padding; the drawn width depends on the row. */
function labelWidth(el: HTMLElement, text: string) {
  const cs = getComputedStyle(el);
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return estimate(text);
  canvas.font = "600 " + cs.fontSize + " " + cs.fontFamily;
  return Math.ceil(canvas.measureText(text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 2);
}

export default function OverflowTabs<V extends string>({ items, value, onChange, label, all }: {
  items: readonly [Item<V>, ...Item<V>[]];
  value: V;
  onChange: (v: V) => void;
  label: string;
  all?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 0);
  const sizes = useRef(new Map<string, number>());
  const [, measured] = useState(0);
  const [open, setOpen] = useState(false);
  // Labels are measured in a drawn tab's font, which does not change as tabs move to the menu,
  // so the split settles after one measurement.
  useLayoutEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[role="tab"]');
    if (!el) return;
    let changed = false;
    for (const t of items) {
      if (typeof t.label !== "string" || sizes.current.has(t.value + "\u0000" + t.label)) continue;
      sizes.current.set(t.value + "\u0000" + t.label, labelWidth(el, t.label));
      changed = true;
    }
    if (changed) measured((n) => n + 1);
  });
  // The tab list draws a few pixels of its own around the tabs.
  const { shown, rest } = all ? { shown: items, rest: [] } : split(items, value, Math.max(0, width - 8), (t) => sizes.current.get(t.value + "\u0000" + t.label) ?? estimate(t.label));
  return (
    <div ref={box} className={css.row}>
      <SegmentedTabs<V> size="sm" label={label} value={value} onChange={onChange} items={shown as [Item<V>, ...Item<V>[]]} />
      {rest.length > 0 && (
        <Menu
          open={open}
          onClose={() => setOpen(false)}
          align="end"
          portal
          items={rest.map((t) => ({ id: t.value, label: t.label }))}
          onSelect={(id) => {
            onChange(id as V);
            setOpen(false);
          }}
          anchor={
            <Button data-dsh-control variant="ghost" size="sm" className={css.more} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              更多
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M3 4.5l3 3 3-3" />
              </svg>
            </Button>
          }
        />
      )}
    </div>
  );
}
