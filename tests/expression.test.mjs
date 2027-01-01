import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import * as editor from "../client/upstream/expressionEditorUtils.ts";

const componentNames = ["Tick", "Air", "Cs", "Ct"];
const parameterNames = ["close", "day", "night", "back", "k", "rate"];
const analyze = (expr, singleBasis = false) => editor.analyzeExpression(expr, {
  cellType: "rateExpr", componentNames, parameterNames, singleBasis,
});
const valid = [
  "where(Tick<close,day,night)*back", "where(Tick<close,day,night)*Air",
  "where (Tick <= close, max(+Air, k, 3), where(Air>=k, -rate, day))",
  "where(Cs>Ct, Cs-Ct, 0)", "where(Air<k, Tick>close, Air<=k)",
  "abs((Tick<close)+(Air>k))", "clip(Air, 0)", "clip(Air, 0, 1)",
  "min(k)", "max(k, e, pi)", "exp(-k) + log(1.) + sqrt(.5) + pow(k, 2)",
  "(Air+1)**-2", "k * 1.5e-3 + 2E+2 / 1_000", "max(1, 2,)",
];
const invalid = [
  "where(Tick<close,day)", "where(Tick<close,day,night,0)", "where",
  "Tick<close<day", "Tick >= close > 0", "Air==k", "Air!=k", "Air=k",
  "Air^2", "Air%2", "Air//2", "Air***2", "Air<>k", "Air< =k",
  "min()", "clip(k)", "clip(k,1,2,3)", "exp(1,2)", "pow(k)", "pow(,2)",
  "k(Air)", "Air k", "2Air", "k *", "(k,Air)", "()", "1e-3.2", "1e309",
  "where(Tick<close,typo,night)", "where(Tick<close,day,night", "Air)", "",
];

test("速率与传质公式保留原文，正确识别条件、比较、幂及科学计数法", () => {
  for (const source of valid) {
    const { tokens, issues } = analyze(source);
    assert.deepEqual(issues, [], source);
    assert.equal(tokens.map(t => t.value).join(""), source);
    for (const token of tokens) assert.equal(source.slice(token.start, token.end), token.value);
  }
  const { tokens } = analyze("where(Tick<=close,day,night)**2");
  assert.deepEqual(tokens.filter(t => t.role === "function" || t.role === "operator").map(t => t.value),
    ["where", "<=", "**"]);
});

test("拒绝非引擎运算符、链式比较、错误参数个数和残缺公式，保留错误定位", () => {
  for (const source of invalid) assert.ok(analyze(source).issues.length, source);
  const { tokens, issues } = analyze("where(Tick<close,typo,night)");
  assert.deepEqual(issues.map(i => i.code), ["UNKNOWN_SYMBOL"]);
  assert.deepEqual(tokens.filter(t => t.role === "unknownSymbol").map(t => t.value), ["typo"]);
  assert.equal(analyze("Air k").issues[0].code, "MISSING_OPERATOR_BETWEEN_SYMBOLS");
  assert.equal(analyze("(Air").issues[0].code, "UNMATCHED_LEFT_PAREN");
  assert.equal(analyze("Air)").issues[0].code, "UNMATCHED_RIGHT_PAREN");
});

test("参数引用和改名不会把数字中的指数、分隔符识别为参数", () => {
  assert.deepEqual([...editor.symbolsOf("1E-3 + 1e3 + 1_000 * Air")], ["Air"]);
  const source = "where(E<1E-3, e3, 1e3) * E2";
  assert.equal(editor.renameSymbol(source, "E", "k"), "where(k<1E-3, e3, 1e3) * E2");
  assert.equal(editor.renameSymbol(source, "e3", "k"), "where(E<1E-3, k, 1e3) * E2");
});

test("单基准草稿按旧校验器限制提示，切换多基准即可使用条件语法", () => {
  for (const source of ["where(Tick<close,day,night)", "Air>k", "min(k)", "max(k)", "clip(k,0)"]) {
    assert.ok(analyze(source, true).issues.length, source);
    assert.deepEqual(analyze(source).issues, [], source);
  }
  assert.deepEqual(analyze("clip(min(k,day),0,1)*Air", true).issues, []);
  assert.equal(editor.functionNames(true).includes("where"), false);
  assert.equal(editor.functionNames(false).includes("where"), true);
});

test("公式编辑器与 NumPy 引擎的函数表、参数个数和表达式接受范围一致", { skip: !process.env.AW_PYTHON }, () => {
  const calls = editor.functionNames().flatMap(name => [0, 1, 2, 3, 4].map(n =>
    name + "(" + Array(n).fill("k").join(",") + ")"));
  const cases = [...valid, ...invalid, ...calls];
  const engine = JSON.parse(execFileSync(process.env.AW_PYTHON, ["-B", "-c", `
import json, sys
sys.path.insert(0, "core")
from numpy_core.udm import FUNCTIONS, expression
symbols, cases = json.load(sys.stdin)
def accepts(source):
    try:
        expression(source, symbols)
        return True
    except ValueError:
        return False
print(json.dumps([sorted(FUNCTIONS), [accepts(x) for x in cases]]))
`], { cwd: new URL("../", import.meta.url), input: JSON.stringify([[...componentNames, ...parameterNames], cases]) }));
  assert.deepEqual(editor.functionNames().sort(), engine[0]);
  for (const [i, source] of cases.entries()) assert.equal(!analyze(source).issues.length, engine[1][i], source);
});
