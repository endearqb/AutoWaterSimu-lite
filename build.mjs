import { writeNotices } from "./scripts/third-party.mjs";
import { build, transform } from "esbuild";
import fs from "node:fs";
const flowStyle = {
  name: "scope-react-flow-styles",
  setup(builder) {
    builder.onLoad(
      { filter: /@xyflow[\\/]react[\\/]dist[\\/]style\.css$/ },
      ({ path }) => ({
        loader: "css",
        contents:
          "@scope (.aw-workspace) {" +
          fs
            .readFileSync(path, "utf8")
            .replaceAll("dashdraw", "aw-m1-dashdraw") +
          "}",
      }),
    );
  },
};
const result = await build({
  plugins: [flowStyle],
  metafile: true,
  entryPoints: ["client/index.tsx"],
  bundle: true,
  write: false,
  outdir: "lib",
  platform: "browser",
  format: "cjs",
  jsx: "automatic",
  // Keep CSS Modules class names scoped and readable rather than single-letter global names.
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  legalComments: "eof",
  // Host-shared modules resolve through the DSH module loader; never bundle a second copy.
  external: [
    "react",
    "react/jsx-runtime",
    "react-dom",
    "react-dom/client",
    "@deepseek-ai/dsh-client-ui-primitives",
  ],
  define: { "process.env.NODE_ENV": '"production"' },
});
const css = result.outputFiles.find((f) => f.path.endsWith(".css")).text;
const rawJs = result.outputFiles.find((f) => f.path.endsWith(".js")).text;
// Minify JS identifiers in a second pass so bundle size stays compact while CSS Modules
// class name string literals and emitted CSS selectors keep their scoped module prefixes.
const js = (await transform(rawJs, { minify: true, legalComments: "eof" })).code;
fs.mkdirSync("lib", { recursive: true });
fs.writeFileSync(
  "lib/client.js",
  `window.__ModuleLoader__.load({id:"dsh-autowatersimu-lite",factory:(require)=>{const module={exports:{}};const exports=module.exports;\n${js}\nconst face=module.exports;return {...face,apply(ctx){ctx.effect(()=>{const css=document.createElement('style');css.textContent=${JSON.stringify(css)};document.head.append(css);return ()=>css.remove()});return face.apply(ctx)}}}});`,
);
const { contractMetafile } = await import("./compile-contracts.mjs");
await import("./build-bsm1.mjs");

// The prebuilt plugin can unpack its runtime before Python or npm is available.
const zip = await build({
  metafile: true,
  entryPoints: ["yauzl"], absWorkingDir: process.cwd(), bundle: true, platform: "node",
  format: "cjs", outfile: "lib/zip-reader.cjs", minify: true,
  banner: { js: ["yauzl", "pend"].map(name =>
    "/* " + name + "\n" + fs.readFileSync("node_modules/" + name + "/LICENSE", "utf8") + " */").join("\n") },
});
writeNotices([result.metafile, contractMetafile, zip.metafile]);
