import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ts = createRequire(new URL("../package.json", import.meta.url))("typescript");
const baselinePath = path.join(root, "typecheck-baseline.json");
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--write-baseline")) {
  throw new Error("Usage: node scripts/check-types.mjs [--write-baseline]");
}
const configPath = path.join(root, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath), {}, configPath);
if (parsed.errors.length) {
  throw new Error(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
}
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = ts.getPreEmitDiagnostics(program);
const counts = new Map();
for (const diagnostic of diagnostics) {
  const file = diagnostic.file;
  const relative = file && path.relative(root, file.fileName).split(path.sep).join("/");
  // Config, missing-package and declaration errors must never enter the debt allowance.
  if (!file || !relative.startsWith("client/") || [2307, 2688, 2882, 6053].includes(diagnostic.code)) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  }
  const position = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
  const entry = {
    file: relative,
    code: diagnostic.code,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    source: file.text.split(/\r?\n/)[position.line].trim(),
  };
  const key = JSON.stringify(entry);
  counts.set(key, (counts.get(key) ?? 0) + 1);
}
const actual = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => ({ ...JSON.parse(key), count }));
if (args.includes("--write-baseline")) {
  fs.writeFileSync(baselinePath, JSON.stringify({
    version: 1,
    compiler: ts.version,
    scope: "Existing client TypeScript diagnostics; additions require explicit review. Host JS is linted, not typechecked.",
    diagnostics: actual,
  }, null, 2) + "\n");
  console.log(`Recorded ${diagnostics.length} existing TypeScript diagnostics. Review the baseline diff before committing.`);
} else {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  if (baseline.version !== 1 || baseline.compiler !== ts.version) {
    throw new Error("TypeScript version or baseline format changed; review and regenerate the baseline explicitly.");
  }
  const expected = new Map(baseline.diagnostics.map(({ count, ...entry }) => [JSON.stringify(entry), count]));
  let added = 0, removed = 0;
  for (const key of new Set([...counts.keys(), ...expected.keys()])) {
    const delta = (counts.get(key) ?? 0) - (expected.get(key) ?? 0);
    if (!delta) continue;
    const entry = JSON.parse(key);
    if (delta > 0) added += delta;
    else removed -= delta;
    console.error(`${delta > 0 ? "NEW" : "RESOLVED"} ${entry.file} TS${entry.code} (${Math.abs(delta)}): ${entry.message}`);
  }
  console.log(`TypeScript: ${parsed.fileNames.length} source files; ${diagnostics.length} known diagnostics; ${added} new; ${removed} resolved.`);
  if (added || removed) {
    console.error("Fix new diagnostics. Remove resolved allowances by explicitly reviewing and updating the baseline.");
    process.exitCode = 1;
  }
}
