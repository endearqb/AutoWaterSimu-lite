// The rate expression editor, opened in place under a Petersen matrix rate cell. Symbols are
// coloured as they are typed, unknown ones are flagged, and the variables, parameters and
// functions in scope can be inserted at the caret.
import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { analyzeExpression, functionNames, type ExpressionAnalysisResult, type ExpressionIssue } from "./upstream/expressionEditorUtils";
import css from "./UdmPanel.module.css";

function hint(issue: ExpressionIssue) {
  const meta = issue.meta;
  const symbols = meta?.symbols?.join("、");
  switch (issue.code) {
    case "UNKNOWN_SYMBOL": return `未定义符号「${symbols}」`;
    case "UNKNOWN_CHAR": return symbols === "^" ? "幂运算请用 ** 或 pow(x, 2)，不能用 ^" : `无法识别字符「${symbols}」`;
    case "INVALID_NUMBER": return `请将「${symbols}」改为有效的有限数值`;
    case "INVALID_SYNTAX": return `请检查「${symbols}」附近的运算符和参数`;
    case "CHAINED_COMPARISON": return "不支持连续比较，请拆成单次比较";
    case "REQUIRES_MULTI_BASIS": return "使用 where 或比较运算，请在「反应定义与单位」中选择「编辑为多基准定义」";
    case "FUNCTION_ARITY": return `${meta?.name} 的参数个数应为 ${meta?.count}`;
    case "UNMATCHED_RIGHT_PAREN": return "多出一个右括号";
    case "UNMATCHED_LEFT_PAREN": return "缺少右括号";
    case "MISSING_OPERATOR_BETWEEN_SYMBOLS": return `在「${meta?.pairs?.join("、")}」之间补上运算符`;
    case "EMPTY_EXPRESSION": return "填写速率表达式";
    default: return issue.message;
  }
}

/** Coloured tokens of an expression; also used for the rate cells of the matrix. */
export function Tokens({ expr, components, parameters }: { expr: string; components: string[]; parameters: string[] }) {
  const { tokens } = analyzeExpression(expr, { cellType: "rateExpr", componentNames: components, parameterNames: parameters });
  return <TokenSpans tokens={tokens} />;
}

function TokenSpans({ tokens }: Pick<ExpressionAnalysisResult, "tokens">) {
  return (
    <>
      {tokens.map((t, i) => (
        <span key={i} data-role={t.role}>
          {t.value}
        </span>
      ))}
    </>
  );
}

export default function UdmFormula({
  anchor,
  sheet,
  process,
  rateUnit,
  singleBasis,
  value,
  components,
  parameters,
  intermediates = [],
  onSave,
  onClose,
}: {
  anchor: HTMLElement;
  sheet: HTMLElement;
  process: string;
  rateUnit: string;
  singleBasis: boolean;
  value: string;
  components: string[];
  parameters: string[];
  intermediates?:string[];
  onSave: (value: string) => void;
  onClose: () => void;
}) {
  const hints = useId(), unitId = useId();
  const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  const box = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(value);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const rateSymbols = [...parameters,...intermediates];
  const { tokens, issues } = analyzeExpression(text, { cellType: "rateExpr", componentNames: components, parameterNames: rateSymbols, singleBasis });
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      if (!el) return;
      const a = anchor.getBoundingClientRect(),
        s = sheet.getBoundingClientRect(),
        canvas = (sheet.offsetParent ?? sheet).getBoundingClientRect();
      // Below the cell when it fits in the sheet, otherwise above it, over the canvas if need be.
      const below = a.bottom - s.top + 6,
        above = Math.max(canvas.top - s.top + 8, a.top - s.top - el.offsetHeight - 6);
      setAt({
        top: below + el.offsetHeight > s.height - 8 ? above : below,
        left: Math.max(8, Math.min(a.left - s.left, s.width - el.offsetWidth - 8)),
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(sheet);
    return () => {
      ro.disconnect();
      anchor.focus();
    };
  }, [anchor, sheet]);
  // A visibility:hidden textarea cannot receive focus until positioning has committed.
  const placed = at !== null;
  useLayoutEffect(() => {
    if (!placed) return;
    input.current?.focus();
    input.current?.setSelectionRange(value.length, value.length);
  }, [placed]);
  function insert(symbol: string) {
    const el = input.current;
    if (!el) return;
    const start = el.selectionStart,
      end = el.selectionEnd;
    setText(text.slice(0, start) + symbol + text.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + symbol.length, start + symbol.length);
    });
  }
  const groups: [string, string[], string][] = [
    ["变量", components, "component"],
    ["参数", parameters, "parameter"],
    ...(intermediates.length ? [["中间量",intermediates,"parameter"] as [string,string[],string]] : []),
    ["函数", functionNames(singleBasis).map(name => name + "("), "function"],
  ];
  return (
    <div
      ref={box}
      className={css.formula}
      role="dialog"
      aria-label={`速率表达式 · ${process}`}
      style={at ? { top: at.top, left: at.left } : { visibility: "hidden" }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
          if (e.key === "Enter" || e.key === "Escape") e.stopPropagation();
          return;
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) onSave(text);
        }
      }}
    >
      <div className={css.formulaHead}>
        <strong>ρ · {process}</strong>
        <small id={unitId}>{rateUnit.trim() || "速率单位待填写"}</small>
      </div>
      <div className={css.formulaInput}>
        <pre aria-hidden="true">
          <TokenSpans tokens={tokens} />
          {"\n"}
        </pre>
        <textarea
          aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
          ref={input}
          value={text}
          maxLength={512}
          spellCheck={false}
          aria-label={"公式文本"}
          aria-invalid={issues.length > 0 || undefined}
          aria-describedby={unitId + " " + hints}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <p id={hints} className={css.formulaHint} aria-live="polite" data-ok={!issues.length || undefined}>
        {issues.length ? issues.map(hint).join("；") : "可以写入"}
      </p>
      <div className={css.symbols}>
        {groups.map(([label, list, role]) => (
          <React.Fragment key={label}>
            <span>{label}</span>
            <div>
              {list.filter(Boolean).length
                ? list.filter(Boolean).map((s) => (
                    <button key={s} type="button" data-role={role} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(s)}>
                      {s.replace("(", "")}
                    </button>
                  ))
                : "—"}
            </div>
          </React.Fragment>
        ))}
      </div>
      <div className={css.formulaFoot}>
        <small>{apple ? "⌘" : "Ctrl"}+Enter 写入 · Esc 取消</small>
        <Button type="button" variant="outline" size="sm" aria-keyshortcuts="Escape" onClick={onClose}>
          {"取消"}
        </Button>
        <Button type="button" variant="primary" size="sm" onClick={() => onSave(text)}>
          {"写入"}
        </Button>
      </div>
    </div>
  );
}
