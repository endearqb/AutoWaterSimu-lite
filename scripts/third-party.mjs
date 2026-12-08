import fs from "node:fs";
import path from "node:path";

// Collect the licenses of packages actually included in an esbuild bundle.
export function thirdPartyNotices(metafiles) {
  const packages = new Map();
  for (const meta of metafiles) {
    for (const input of Object.keys(meta.inputs)) {
      if (!input.startsWith("node_modules/")) continue;
      let dir = path.dirname(input);
      while (dir !== "." && dir !== "node_modules") {
        const file = path.join(dir, "package.json");
        if (fs.existsSync(file)) {
          const { name, version } = JSON.parse(fs.readFileSync(file, "utf8"));
          if (name && version) { packages.set(name + "@" + version, dir); break; }
        }
        dir = path.dirname(dir);
      }
    }
  }
  const notices = [...packages].sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, dir]) => {
    const licenses = fs.readdirSync(dir).filter(file => /^(?:licen[sc]e|copying|notice)(?:[.-].*)?$/i.test(file)).sort();
    if (!licenses.length) throw Error("Missing third-party license for " + name);
    return name + "\n\n" + licenses.map(file => fs.readFileSync(path.join(dir, file), "utf8").trim()).join("\n\n");
  });
  return notices.join("\n\n--------------------\n\n") + "\n";
}

export function writeNotices(metafiles) {
  fs.writeFileSync("THIRD-PARTY-NOTICES.txt", thirdPartyNotices(metafiles));
}
