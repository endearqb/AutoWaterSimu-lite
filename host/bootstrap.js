import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

export function locations(env = process.env) {
  const base = path.join(
    env.DSH_HOME || path.join(os.homedir(), ".dsh"),
    "autowatersimu-lite",
  );
  const legacy = path.join(base, "desktop-m4", "projects");
  const root =
    env.AW_PROJECT_ROOT ||
    (fs.existsSync(path.join(legacy, "bindings.json"))
      ? legacy
      : path.join(base, "projects"));
  if (!path.isAbsolute(root) || !path.isAbsolute(base))
    throw Error("项目和计算目录必须是绝对路径");
  if (env.AW_PROJECT_ROOT && !fs.existsSync(path.join(root, "bindings.json")))
    throw Error("指定项目目录缺少 bindings.json；请检查 AW_PROJECT_ROOT");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(root, "bindings.json"))) {
    // Publish a complete empty registry in one step even if two hosts start together.
    const tmp = path.join(root, ".init-" + randomBytes(12).toString("hex"));
    fs.writeFileSync(tmp, "[]\n", { mode: 0o600, flag: "wx" });
    try {
      fs.linkSync(tmp, path.join(root, "bindings.json"));
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    } finally {
      fs.unlinkSync(tmp);
    }
  }
  return { root, compute: path.join(base, "compute") };
}
