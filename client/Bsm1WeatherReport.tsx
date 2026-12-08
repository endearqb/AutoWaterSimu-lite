// Open-loop BSM1 weather check: the run minus the independent IWA C reference at every saved
// point, inside the pointwise tolerance, one chart per effluent indicator.
import React, { useState } from "react";
import { Chart } from "./ResultChart";
import { fmt, hours } from "./resultFormat";
import css from "./Bsm1WeatherReport.module.css";
import { weatherNames } from "../shared/bsm1-weather.js";

type Row = { index:number; flow_m3_h?:number; time_h: number; nh: number; nh_reference: number; tss: number; tss_reference: number };
type Stats = { matched: number; rmse: number; max_abs: number; max_time_h: number;
  week_mean: number; reference_week_mean: number };
export type WeatherResult = { rows: Row[]; benchmark: { weather: keyof typeof weatherNames; points: number; passed: boolean;
  nh: Stats; tss: Stats; seed: { run_id: string; revision: number; time_h: number };
  flow?:{matched:number;max_abs:number}; reference_mode?:"layer"; iwa?:Record<"nh"|"tss",{c_week:number;c_delta:number;appendix_delta:number}>;
  published_week?: { nh: number; tss: number }; atol: number; rtol: number } };
const indicators = [
  { key: "nh", reference: "nh_reference", label: "出水氨氮", unit: "mg N/L" },
  { key: "tss", reference: "tss_reference", label: "出水 TSS", unit: "mg/L" },
] as const;

export function Bsm1WeatherReport({ result }: { result: WeatherResult }) {
  const { rows, benchmark: b } = result;
  const dry = b.weather === "dry", name = weatherNames[b.weather];
  const [view, setView] = useState<"residual" | "overlay">("residual");
  const referenceName=b.reference_mode==="layer" ? "逐组分参考" : "IWA C 参考";
  const tol = (r: number) => b.atol + b.rtol * Math.abs(r);
  return <section className={css.report} aria-label={"开环" + name + "出水核验"}>
    <h4 className={css.head}><span>开环{name} · 与{referenceName}逐点对照</span>
      <em data-ok={b.passed || undefined}>{b.passed ? "✓ 两项逐点通过" : "✕ 存在超限点"}</em></h4>
    <div className={css.switch} role="group" aria-label="核验视图">
      <button type="button" aria-pressed={view === "residual"} onClick={() => setView("residual")}>与参考之差</button>
      <button type="button" aria-pressed={view === "overlay"} onClick={() => setView("overlay")}>两条曲线</button>
    </div>
    {indicators.map(({ key, reference, label, unit }) => {
      const s = b[key];
      return <section key={key} className={css.indicator}>
        <h5><span>{label}</span><em data-ok={s.matched === b.points || undefined}>{s.matched}/{b.points}</em></h5>
        {view === "residual" ? <Chart height={128} zeroLine unit={unit} describe={label + "与参考之差"}
          series={[{ key: "d", name: "本次 − 参考", tone: "a", points: rows.map(r => ({ t: r.time_h, v: r[key] - r[reference] })) }]}
          band={{ name: "允许误差", points: rows.map(r => ({ t: r.time_h, lo: -tol(r[reference]), hi: tol(r[reference]) })) }} />
        : <Chart height={128} unit={unit} describe={label + "本次与参考曲线"}
          series={[{ key: "a", name: "本次", tone: "a", points: rows.map(r => ({ t: r.time_h, v: r[key] })) },
            { key: "ref", name: referenceName, tone: "b", points: rows.map(r => ({ t: r.time_h, v: r[reference] })) }]} />}
        <p className={css.note}>RMSE {fmt(s.rmse, 3)} · 最大差 {fmt(s.max_abs, 3)}（{hours(s.max_time_h)}）</p>
      </section>;
    })}
    <details><summary>{dry ? "稳态" : "旱天"}来源与评价周均值</summary>
      <p>起点为修订 {b.seed.revision} 的{dry ? "稳态" : "旱天"}第 {b.seed.time_h / 24} 天末点 · <code>{b.seed.run_id}</code></p>
      <p>{b.reference_mode==="layer" ? "逐组分沉降参考从本场父运行的实际保存点单独积分。" : `IWA C 参考从标准${dry ? "稳态" : "旱天"}末点单独积分。`}逐点允许误差为 {b.atol} + {b.rtol} × |参考值|。</p>
      {b.flow && <p>出水流量 {b.flow.matched}/{b.points} 点通过，最大绝对差 {fmt(b.flow.max_abs,3)} m³/h。</p>}
      <div className={css.weekTable}><table><caption>第 7 至 14 天按出水流量加权（672 点）</caption><thead><tr><th>指标</th><th>本次计算</th><th>{referenceName}</th>{b.iwa && <><th>C 参考</th><th>实算 − C</th></>}{b.published_week && <th>附录 4</th>}{b.iwa && <th>实算 − 附录</th>}</tr></thead>
        <tbody>{indicators.map(({ key, label, unit }) => <tr key={key}><th>{label} ({unit})</th>
          <td>{fmt(b[key].week_mean, 5)}</td><td>{fmt(b[key].reference_week_mean, 5)}</td>{b.iwa && <><td>{fmt(b.iwa[key].c_week,5)}</td><td>{fmt(b.iwa[key].c_delta,5)}</td></>}{b.published_week && <td>{b.published_week[key]}</td>}{b.iwa && <td>{fmt(b.iwa[key].appendix_delta,5)}</td>}</tr>)}</tbody></table></div>
      <p>{dry ? "IWA 附录 4 的周均值使用额外旱天预运行后的工况。" : "附录 4 列为公布的 MATLAB 周均值。本次两场共用旱天末点，沿用五池项目的瞬时混合水力。"}</p>
    </details>
  </section>;
}
