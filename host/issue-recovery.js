// Local operator command: renew page access only for the session which already owns this project.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { digest, Projects, writeJson } from "./projects.js";
const [root, project, output] = process.argv.slice(2);
if (!root || !project || !output)
  throw Error(
    "Usage: node host/issue-recovery.js PROJECT_ROOT PROJECT_ID NEW_PRIVATE_FILE",
  );
const projects = new Projects(root);
const bound = projects.entries().find((e) => e.projectId === project);
if (!bound?.sessionId || !bound.capabilityHash)
  throw Error("Project is not already paired");
const code = randomBytes(24).toString("hex");
fs.writeFileSync(output, JSON.stringify({ [project]: code }) + "\n", {
  flag: "wx",
  mode: 0o600,
});
writeJson(path.join(projects.area(bound), ".aw-recovery.json"), {
  owner: bound.sessionId,
  previous: bound.capabilityHash,
  expires: Date.now() + 10 * 60_000,
  ticketHash: digest(code),
});
