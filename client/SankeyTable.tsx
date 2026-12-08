// The Sankey as a table: every term with its value in each run shown, and B − A for a pair.
// sankeyText gives the same rows as tab-separated text for a spreadsheet.
import { Fragment } from "react";
import { fmt, percent, signed } from "./resultFormat";
import { tsv, type Merged } from "./sankeyCompare";
import css from "./FateTab.module.css";

export function SankeyTable({ rows, letters, unit, div, caption }: { rows: Merged[]; letters: string[]; unit: string; div: number; caption: string }) {
  const pair = letters.length === 2;
  const show = (v: number | null) => (v === null ? "—" : fmt(v / div, 4));
  const sections = [...new Set(rows.map((r) => r.section))];
  const cols = 1 + letters.length + (pair ? 2 : 0);
  return (
    <div className={css.tableWrap}>
      <table className={css.table} aria-label={caption + "，单位 " + unit}>
        <thead>
          <tr>
            <th scope="col">项</th>
            {letters.map((l) => (
              <th key={l} scope="col">
                {letters.length > 1 ? l : "数值"}
              </th>
            ))}
            {pair && (
              <>
                <th scope="col">{letters[1] + "−" + letters[0]}</th>
                <th scope="col">变化</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {sections.map((s) => (
            <Fragment key={s}>
              <tr className={css.section}>
                <th scope="colgroup" colSpan={cols}>
                  {s}
                </th>
              </tr>
              {rows
                .filter((r) => r.section === s)
                .map((r) => {
                  const [a, b] = r.values;
                  const p = pair ? percent(a, b) : null;
                  return (
                    <tr key={r.key}>
                      <th scope="row">{r.name}</th>
                      {r.values.map((v, j) => (
                        <td key={j}>{show(v)}</td>
                      ))}
                      {pair && (
                        <>
                          <td>{a === null || b === null ? "—" : signed((b - a) / div, 4)}</td>
                          <td>{p === null ? "—" : signed(p, 3) + "%"}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const sankeyText = (rows: Merged[], letters: string[], unit: string, div: number) => tsv(rows, letters, unit, (v) => String(Number((v / div).toPrecision(6))));
