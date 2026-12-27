import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import semver from "semver";
import { locations } from "../host/bootstrap.js";
import manifest from "../package.json" with { type: "json" };
import { hostEnvironment } from "../scripts/dsh.mjs";
import { BUILD } from "../shared/version.js";

test("Lite supports DSH 0.3 from RC2 and DSH 0.4 from RC1 with matching host packages", () => {
  assert.equal(BUILD, manifest.version);
  const range = manifest.engines.dsh;
  const accepts = version => semver.satisfies(version, range, { includePrerelease: true });
  for (const version of ["0.3.0-rc.2","0.3.0-rc.3","0.3.0-rc.5","0.3.0","0.3.1",
    "0.4.0-rc.1","0.4.0-rc.2","0.4.0","0.4.1","0.4.99"]) {
    assert(accepts(version),version);
    assert(semver.satisfies(version,range),version);
  }
  for (const version of ["0.3.0-rc.1","0.4.0-alpha.1","0.4.0-alpha.3","0.5.0-alpha.1","0.5.0","1.0.0"])
    assert(!accepts(version),version);

  const pin = manifest.devDependencies["@deepseek-ai/dsh-tools"];
  assert(accepts(pin));
  assert.equal(semver.minor(pin),4);
  assert(manifest.scripts["setup:dsh"].split(/\s+/).includes(`@deepseek-ai/dsh@${pin}`));
  for (const [name, version] of Object.entries(manifest.devDependencies)) {
    if (name.startsWith("@deepseek-ai/dsh-")) assert.equal(version, pin, name);
  }
  for (const [name, requirement] of Object.entries(manifest.peerDependencies)) {
    if (name.startsWith("@deepseek-ai/dsh-")) assert.equal(requirement, range, name);
  }
});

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
