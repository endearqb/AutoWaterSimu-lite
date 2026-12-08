// The project's words for its flow roles (进水 or 进料, 水力 or 物流), read wherever the interface
// names them; outside a project the treatment-plant set applies.
import { createContext, useContext } from "react";
import { nodeKindLabels, vocabularyPresets, type Words } from "../shared/vocabulary.js";

const WordsContext = createContext<{ words: Words; kinds: Record<string, string> }>({
  words: vocabularyPresets[0].words,
  kinds: nodeKindLabels(),
});
export const WordsProvider = WordsContext.Provider;
export const useWords = () => useContext(WordsContext).words;
export const useKinds = () => useContext(WordsContext).kinds;

/** Edge flow rules, named in the project's words. */
export const ruleLabelsOf = (w: Words): Record<string, string> => ({ fixed: "固定流量", inlet: "跟随" + w.inlet, balance: "恒容" + w.volume + "平衡" });
