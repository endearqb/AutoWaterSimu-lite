import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import fs from "node:fs";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
const ajv = new Ajv({
  code: { source: true },
  strict: true,
  allowUnionTypes: true,
  ownProperties: true,
});
addFormats(ajv);
const exports = {};
for (const name of [
  "udm_draft",
  "formula_transfer",
  "hydraulics",
  "simulation_input",
  "compute_job",
  "compute_result",
  "artifact",
  "material_balance_time_series",
]) {
  const schema = JSON.parse(
    fs.readFileSync(
      new URL("./contracts/" + name + ".v1.json", import.meta.url),
    ),
  );
  ajv.addSchema(schema);
  exports[name] = schema.$id;
}
const kinetics = JSON.parse(fs.readFileSync(new URL("./contracts/udm_draft.v2.json", import.meta.url)));
ajv.addSchema(kinetics);
exports.udm_draft_v2 = kinetics.$id;
const compiled = await build({
  metafile: true,
  stdin: {
    contents:
      standalone(ajv, exports) +
      '\nexports.validateContract=(name,data)=>{const test=exports[name];if(!test(data))throw Error(name+" "+test.errors[0].instancePath+" "+test.errors[0].message);};',
    resolveDir: process.cwd(),
  },
  platform: "node",
  bundle: true,
  minify: true,
  outfile: "lib/contracts.cjs",
});
export const contractMetafile = compiled.metafile;
