import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { digest, writeJson } from "./projects.js";
const root = process.argv[2];
if (!root) throw new Error("Usage: node host/init-projects.js NEW_DIRECTORY");
fs.mkdirSync(root, { mode: 0o700 });
const template = JSON.parse(
  fs.readFileSync(new URL("../sample.canvas.json", import.meta.url)),
);
const entries = [],
  tickets = {};
for (const [id, cod] of [
  ["A", 10],
  ["B", 33],
]) {
  const editor = structuredClone(template);
  editor.nodes.find((n) => n.id === "n_in").data.COD = cod;
  editor.metadata = { ...editor.metadata, component_schema: { components: ["COD"], unit: "mg/L" } };
  fs.mkdirSync(path.join(root, id), { mode: 0o700 });
  writeJson(path.join(root, id, "model.json"), {
    schema_version: "aw_project.v1",
    project_id: id,
    revision: 1,
    model_family: "material_balance",
    editor,
  });
  tickets[id] = randomBytes(20).toString("hex");
  entries.push({ projectId: id, ticketHash: digest(tickets[id]) });
}
writeJson(path.join(root, "bindings.json"), entries);
// For the operator only; each ticket is consumed once and is never a read/write token.
process.stdout.write(JSON.stringify(tickets) + "\n");
