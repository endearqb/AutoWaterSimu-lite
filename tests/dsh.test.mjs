import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { locations } from "../host/bootstrap.js";
import { hostEnvironment } from "../scripts/dsh.mjs";

test("Lite development and UI hosts ignore inherited project, CLI and worker locations", t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "aw-lite-host-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const outside = path.join(base, "outside");
  const parent = {
    PATH: process.env.PATH,
    DSH_HOME: outside,
    DSH_AGENTS_HOME: outside,
    DSH_DOCUMENTS_HOME: outside,
    AW_PROJECT_ROOT: outside,
    AW_PYTHON: outside,
    AW_WORKER_ROOT: outside,
    AW_DSH_CLI: outside,
    NODE_PATH: outside,
  };
  for (const name of ["dev-current", "ui-test"]) {
    const dir = path.join(base, name);
    const env = hostEnvironment(dir, parent);
    assert.equal(env.PATH, parent.PATH);
    assert.equal(env.DSH_AGENTS_HOME, path.join(dir, "agents"));
    assert.equal(env.DSH_DOCUMENTS_HOME, path.join(dir, "documents"));
    assert(!Object.values(env).includes(outside));
    const data = path.join(dir, "dsh", "autowatersimu-lite");
    assert.deepEqual(locations(env), { root: path.join(data, "projects"), compute: path.join(data, "compute") });
    assert(fs.existsSync(path.join(data, "projects", "bindings.json")));
  }
  assert(!fs.existsSync(outside));
  assert.equal(parent.AW_PROJECT_ROOT, outside);
});
