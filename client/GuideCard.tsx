// What to ask the Agent about the open project, and where its recovery file lives: a card over
// the canvas, opened from the 新建 menu.
import React, { useEffect, useRef } from "react";
import clsx from "clsx";
import { CopyButton } from "./CopyText";
import CopyText from "./CopyText";
import glass from "./liquidGlass.module.css";
import css from "./GuideCard.module.css";

/** Prompts that work on each kind of project as created from the 新建 menu. */
const prompts: Record<string, { title: string; items: string[] }> = {
  material_balance: {
    title: "物料衡算",
    items: [
      "先预览：把当前进水 COD 从 10 改为 12 mg/L，等我确认。",
      "读取两次成功运行，报告 4 小时出水 COD 和瞬时负荷的差值，并给出原始保存点。",
      "先预览：将现有混合槽改名 A1，增加 A2 和 O，三池各 10 m³，串联、流量 100 m³/h，等我确认。",
    ],
  },
  udm: {
    title: "UDM 反应模型",
    items: [
      "读取当前反应池的 UDM 草稿，逐个说明过程的速率式，并检查计量系数是否守恒。",
      "在当前反应模型里增加一级衰减过程：B 以 b·B 的速率消失，b 取 0.02/h，写入草稿，等我校验。",
      "读取最近一次成功运行，报告各反应池 4 小时的各组分浓度，并给出原始保存点。",
    ],
  },
  bsm1_open_steady: {
    title: "BSM1 五池流程",
    items: [
      "先预览：把原水 S_NH 提高 20%，其他进水不变，等我确认。",
      "读取最近两次成功运行，比较上清出水 S_NH 和 S_NO 的差值，并给出原始保存点。",
      "说明 R1–R5 各池的作用与容积，以及上清出水和剩余污泥怎样从十层沉淀池得到。",
    ],
  },
  asm1: {
    title: "ASM1 十层闭路",
    items: [
      "先预览：把原水 X_S 从 350 改为 525 mg/L，等我确认。",
      "读取最近两次成功运行，比较 4 小时各层 X_S 的剖面变化，并给出原始保存点。",
      "说明十层沉淀池的传质边怎样计算层间沉降通量，各用了哪些参数。",
    ],
  },
};

export default function GuideCard({
  family,
  project,
  recovery,
  onClose,
}: {
  family: string;
  project: string;
  /** The recovery file of a workspace project; legacy pairings have none. */
  recovery: string | null;
  onClose: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  const group = prompts[family] ?? prompts.material_balance;
  return (
    <section
      ref={box}
      tabIndex={-1}
      data-dsh-control
      role="dialog"
      aria-label="示例提问与项目恢复"
      className={clsx(glass.sheet, css.card)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className={css.head}>
        <strong>问 Agent</strong>
        <span className={css.meta}>
          {project} · {group.title}
        </span>
        <button type="button" className={css.close} aria-label="关闭示例提问" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className={css.body}>
        <ul className={css.prompts}>
          {group.items.map((q) => (
            <li key={q}>
              <span>{q}</span>
              <CopyButton text={q} label="提问" />
            </li>
          ))}
        </ul>
        <h3 className={css.sub}>项目恢复</h3>
        {recovery ? (
          <>
            <p className={css.hint}>页面丢失绑定时，在原会话选择这个文件；每次恢复后用最新的一份。</p>
            <CopyText className={css.path} text={recovery} label="恢复文件路径" />
          </>
        ) : (
          <p className={css.hint}>本项目沿用旧版配对；恢复时请选择原会话的一次性恢复文件。</p>
        )}
        <p className={css.credit}>
          <a href="https://github.com/endearqb/AutoWaterSimu" target="_blank" rel="noreferrer">
            AutoWaterSimu · endearqb
          </a>
        </p>
      </div>
    </section>
  );
}
