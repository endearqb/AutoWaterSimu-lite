// The words the interface uses for a project's flow roles, so a chemical or logistics model reads
// 进料 and 物流 where a treatment plant reads 进水 and 水力. A template sets the default set; the
// project may switch set or override single words in ui_state.vocabulary, which never reaches a run.

/** Each word the interface varies, with what it names and the treatment-plant default. */
export const vocabularyKeys = /** @type {const} */ ({
  inlet: { role: "进入流程的节点", water: "进水" },
  outlet: { role: "离开流程的节点", water: "排口" },
  effluent: { role: "离开流程的物流", water: "出水" },
  flow: { role: "节点之间的输送", water: "水力" },
  volume: { role: "输送量的平衡", water: "水量" },
  recycle: { role: "逆流程方向的输送", water: "回流" },
});
/** @typedef {keyof typeof vocabularyKeys} WordKey */
/** @typedef {Record<WordKey, string>} Words */

/** @type {{id: string, label: string, words: Words}[]} */
export const vocabularyPresets = [
  { id: "water", label: "水处理", words: { inlet: "进水", outlet: "排口", effluent: "出水", flow: "水力", volume: "水量", recycle: "回流" } },
  { id: "material", label: "物料流程", words: { inlet: "进料", outlet: "出料口", effluent: "出料", flow: "物流", volume: "流量", recycle: "循环" } },
];
/** Templates that ship a set other than water name it here; every current template is a plant. */
const templatePresets = /** @type {Record<string, string>} */ ({});
export const wordMax = 8;
// eslint-disable-next-line no-control-regex -- Words must reject control characters.
const control = /[\u0000-\u001f\u007f]/;
const plain = (/** @type {unknown} */ v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The set a project starts from: its own choice, else its template's, else water. */
export function presetOf(/** @type {any} */ g) {
  const own = g?.ui_state?.vocabulary?.preset;
  return vocabularyPresets.find((p) => p.id === own) ?? vocabularyPresets.find((p) => p.id === templatePresets[g?.metadata?.template_source]) ?? vocabularyPresets[0];
}

/** The words to show for a project: its set with its own overrides on top. @returns {Words} */
export function wordsOf(/** @type {any} */ g) {
  const words = { ...presetOf(g).words };
  const own = g?.ui_state?.vocabulary?.words;
  if (plain(own)) for (const k of /** @type {WordKey[]} */ (Object.keys(vocabularyKeys))) if (typeof own[k] === "string" && own[k]) words[k] = own[k];
  return words;
}

// Palette order and default names for nodes added to a model.
export const addableNodeLabels = {
  input: "入口",
  tank: "混合单元",
  udm: "UDM反应单元",
  output: "出口",
};
/** The water palette has generic node types; other presets and explicit inlet/outlet names follow the project. */
export function nodeKindLabels(/** @type {any} */ g = undefined, words = wordsOf(g)) {
  const water = presetOf(g).id === "water";
  const overrides = g?.ui_state?.vocabulary?.words;
  return {
    ...addableNodeLabels,
    input: water && !overrides?.inlet ? addableNodeLabels.input : words.inlet,
    output: water && !overrides?.outlet ? addableNodeLabels.output : words.outlet,
    asm1: "ASM1 生化池",
  };
}

/** The first problem of a stored or proposed vocabulary, or null. */
export function vocabularyError(/** @type {any} */ v) {
  if (!plain(v) || !Object.keys(v).every((k) => k === "preset" || k === "words")) return "用词需要 {preset?, words?}";
  if (v.preset !== undefined && !vocabularyPresets.some((p) => p.id === v.preset))
    return "未知的用词预设 " + String(v.preset) + "，可用：" + vocabularyPresets.map((p) => p.id + "（" + p.label + "）").join("、");
  if (v.words === undefined) return null;
  if (!plain(v.words)) return "words 应为对象";
  for (const [k, w] of Object.entries(v.words)) {
    if (!Object.hasOwn(vocabularyKeys, k)) return "未知的用词 " + k + "，可用：" + Object.keys(vocabularyKeys).join("、");
    if (typeof w !== "string" || !w.trim() || w.trim().length > wordMax || control.test(w)) return k + " 须为 1–" + wordMax + " 字";
  }
  return null;
}
