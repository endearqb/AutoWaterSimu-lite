import assert from "node:assert/strict";
import test from "node:test";
import { valueTicks } from "../client/resultFormat.ts";
import { rowStretch } from "../client/resultGeometry.ts";
import { parseDocumentText } from "../shared/document.js";
import { frozenByteLimit, frozenDigest, jsonBytes } from "../host/run-files.js";
import { digest } from "../host/projects.js";

test("import handles long strings, escapes, nested scopes and equivalent JSON keys", () => {
  const text = ']},"name":'.repeat(120000) + "\\";
  const src = {text, rows:[{name:"1"}, {name:"2", nested:{name:"3"}}]};
  assert.deepEqual(parseDocumentText("\uFEFF" + JSON.stringify(src)), src);
  const duplicate = '{"text":' + JSON.stringify(text) + ',"nested":{"a":1,"\\u0061" \n:2}}';
  assert.throws(() => parseDocumentText(duplicate), {code:"DUPLICATE_KEY"});
  assert.throws(() => parseDocumentText('{"x":9007199254740993}'), {code:"UNREPRESENTABLE_NUMBER"});
});

test("preflight checks the UTF-8 size of the exact serialized snapshot and job", () => {
  assert.equal(frozenByteLimit, 8 * 1024 * 1024);
  const input = {label:"沉淀池", data:""};
  input.data = "a".repeat(frozenByteLimit - jsonBytes(input).length);
  assert.equal(jsonBytes(input).length, frozenByteLimit);
  assert.equal(frozenDigest(input), digest(jsonBytes(input)));
  input.data += "x";
  assert.throws(() => frozenDigest(input), {code:"INPUT_TOO_LARGE"});
});

test("nearly constant large values produce finite, increasing axis ticks", () => {
  for (const [low, high] of [[10000, 10000.000000000002], [-1e9, -1e9 + 1e-6], [0,0], [1,9]]) {
    const {ticks, lo, hi, step} = valueTicks(low, high);
    assert(ticks.length >= 2 && ticks.length <= 10 && step > 0);
    assert(lo <= low && hi >= high);
    assert(ticks.every((v,i) => Number.isFinite(v) && (!i || v > ticks[i - 1])));
  }
});

test("result readings only stretch overlapping columns, without changing saved coordinates", () => {
  const node = (id,x,y) => ({id, position:{x,y}});
  const graph = {nodes:[node("L1", 0, -120),node("L2", 0, 0),node("eff", 200, -60)]};
  const sizes = {nodes:new Map(graph.nodes.map(n => [n.id, {width:100,height:144}]))};
  assert.equal(rowStretch(graph, sizes), 156 / 120);
  assert.equal(graph.nodes[0].position.y, -120);
  sizes.nodes.get("L1").height = 90;
  assert.equal(rowStretch(graph, sizes), 1);
});
