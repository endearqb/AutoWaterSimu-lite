import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { bundledSkills, installModelOnlyProfile, readModelAttachment, registerDomainTools } from "../host/model-session.js";

const require = createRequire(new URL("../package.json", import.meta.url));
const { Context } = require("@deepseek-ai/cordis");
const { createScope } = require("@deepseek-ai/dsh-scope");
const { ToolsService, defineTool } = require("@deepseek-ai/dsh-tools");
const { NativeToolRegistry } = require("@deepseek-ai/dsh-tools/pipeline");

test("DSH discovers and loads every bundled skill without other skill roots", async t => {
  const { FileSystemSkillProvider } = require("@deepseek-ai/dsh-skill-filesystem");
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const control = { signal: new AbortController().signal, invalidate() {} };
  const provider = new FileSystemSkillProvider(root, control, bundledSkills);
  t.after(() => provider.dispose());
  const rows = await provider.list({});
  const directories = fs.readdirSync(bundledSkills.bundledSkillDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  assert(directories.length > 0);
  assert.deepEqual(rows.map(row => row.name).sort(), directories);
  for (const row of rows) {
    assert.equal(row.provider, "autowatersimu-lite");
    const skill = await provider.get(row, {});
    assert(skill.content.trim(), row.name);
  }
});

test("DSH 的真实作用域、调度、同名替换和恢复冲突回滚", async t => {
  const previous = process.env.AW_MODEL_ONLY;
  process.env.AW_MODEL_ONLY = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.AW_MODEL_ONLY;
    else process.env.AW_MODEL_ONLY = previous;
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  root.provide("systemPrompt");
  root.set("systemPrompt", { tools() {} });
  await root.plugin(ToolsService);
  const tools = root.get("tools");
  const agentFor = id => {
    const agent = { id };
    agent.ctx = createScope(root, agent).ctx;
    return agent;
  };
  const first = agentFor("first"), other = agentFor("other");
  const events = new Map();
  let cleanup;
  const ctx = {
    tools, agents: { list: () => [first, other] },
    on(name, fn) { events.set(name, fn); return () => events.delete(name); },
    effect(fn) { cleanup = fn(); },
  };
  const tool = name => defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: "object", additionalProperties: true }, render: () => [] },
    execute: () => ({ name }),
  });
  const names = ["aw_project", "aw_read_model", "aw_read_result", "aw_run", "aw_update_model", "aw_batch"];
  const definitions = registerDomainTools(ctx, ...names.map(tool));
  const call = async (name, args = {}) => (await tools.execute({
    agent: first, signal: AbortSignal.timeout(3000),
    calls: [{ id: "fixture", type: "tool_call", name, arguments: JSON.stringify(args) }],
  })).results[0].result;
  assert.throws(() => installModelOnlyProfile(ctx, definitions.slice(1)), /注册不完整/);
  // No global root. A conflict while restoring the second Agent must release both scopes.
  const occupied = other.ctx.get("tools").setRoot(new NativeToolRegistry());
  assert.throws(() => installModelOnlyProfile(ctx, definitions), { code: "PROFILE_TOOLSET_MISMATCH" });
  assert.equal(events.size, 0);
  assert.equal(tools.get("skill", other), undefined);
  assert.equal(tools.get("aw_run", other), definitions[3]);
  assert.equal(tools.checkGuards({ agent: first }), undefined);
  occupied();
  installModelOnlyProfile(ctx, definitions);
  events.get("agent/created")({ agent: first });
  assert.deepEqual(tools.getAll(first).map(d => d.name).sort(), [...names, "skill"].sort());
  assert.deepEqual((await call("aw_run")).value, { name: "aw_run" });
  const loaded = (await call("skill", {name: "aw-clarifier-setup"})).value;
  assert.equal(loaded.provider, "autowatersimu-lite");
  assert.match(loaded.content, /一维预跑标定三区/);
  for (const name of ["aw-model-review", "aw-long-run", "aw-run-compare", "aw-udm-authoring"]) {
    const result = await call("skill", {name});
    assert.equal(result.value?.name, name);
    assert(result.value.content.includes("AutoWaterSimu"),name);
  }
  assert.equal((await call("skill", {name: "unknown"})).isError, true);
  const unshadow = first.ctx.get("tools").register(tool("aw_run"));
  assert.equal(tools.get("aw_run", first), undefined);
  assert.equal((await call("aw_run")).isError, true);
  assert.equal(tools.get("aw_run", other), definitions[3]);
  unshadow();
  assert.equal(tools.get("aw_run", first), definitions[3]);
  events.get("agent/disposed")({ agent: first });
  assert.throws(() => tools.getAll(first), { code: "TOOL_REGISTRY_UNAVAILABLE" });
  cleanup();
  assert.equal(events.size, 0);
  assert.equal(tools.checkGuards({ agent: other }), undefined);
});

test("DSH attachments are scoped to this session's own user messages", async () => {
  const contents = "水".repeat(8191) + "🌊";
  const bytes = Buffer.from(contents);
  const message = (attachmentId, kind = "user") => ({
    type:"user/message", data:{source:{kind}, content:[{
      type:"file", attachment:{attachmentId, name:"模型.json", bytes:bytes.length},
    }]},
  });
  const agent = {session:{
    surface:{nodes:[0, 1, 2]}, isOwnSeq:seq => seq !== 1,
    async readEvents() { return [message("ok"), message("foreign"), message("generated","tool")]; },
  }};
  const ctx = {get: name => {
    assert.equal(name,"attachments");
    return {async *readFileStream(ref) {
      assert.equal(ref.attachmentId,"ok");
      yield bytes.subarray(0, 1);
      yield bytes.subarray(1);
    }};
  }};
  const read = (args = {}) => readModelAttachment(ctx, agent, args);
  assert.deepEqual((await read()).attachments.map(a => a.attachment_id), ["ok"]);
  await assert.rejects(read({attachment_id:"foreign"}), {code:"ATTACHMENT_UNAVAILABLE"});
  const first = await read({attachment_id:"ok"});
  assert.equal(first.next_offset,8191);
  const last = await read({attachment_id:"ok",offset:first.next_offset});
  assert.equal(first.content + last.content, contents);
  assert.equal(last.next_offset, undefined);
});
