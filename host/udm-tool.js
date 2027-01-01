import v1 from "../contracts/udm_draft.v1.json" with { type: "json" };
import v2 from "../contracts/udm_draft.v2.json" with { type: "json" };
import { udmDraftKiB } from "../shared/solver-settings.js";

const references = Object.fromEntries(Object.entries(v1.properties).map(([key, schema]) =>
  [v1.$id + "#/properties/" + key, schema]));

// Project the two stored contracts onto DSH's schema subset. DSH accepts boolean
// additionalProperties and scalar types. Ajv enforces map values and size limits on save.
function toolField(schema) {
  if (schema.$ref) return toolField(references[schema.$ref]);
  const hints = [];
  if (schema.description) hints.push(schema.description);
  if (schema.maxItems) hints.push("最多 " + schema.maxItems + " 项。");
  if (schema.maxProperties) hints.push("最多 " + schema.maxProperties + " 个目标。");
  if (schema.maxLength) hints.push("最长 " + schema.maxLength + " 字符。");
  const field = hints.length ? { description: hints.join(" ") } : {};

  if (Array.isArray(schema.type)) return { ...field, oneOf: schema.type.map(type => ({ type })) };
  if (schema.type === "array") return { ...field, type: "array", items: toolField(schema.items) };
  if (schema.type === "object") {
    const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, child]) => [
      key, { ...toolField(child), ...(schema.required?.includes(key) && { required: true }) },
    ]));
    return { ...field, type: "object", properties, additionalProperties: schema.additionalProperties !== false };
  }
  if (Object.hasOwn(schema, "const")) return { ...field, type: typeof schema.const, const: schema.const };
  return { ...field, type: schema.type, ...(schema.enum && { enum: schema.enum }) };
}

export const candidateSchema = {
  description: `完整 UDM 草稿，最多 ${udmDraftKiB} KiB。按项目实际组分和本池映射填写 v1 或 v2。`,
  oneOf: [toolField(v1), toolField(v2)],
};
