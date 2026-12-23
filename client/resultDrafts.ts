import { createContext, useContext, useState } from "react";

// In-memory only. ResultView owns one map for the open project and citation.
// A component change can temporarily unmount the result card while its frame loads.
export const ResultDrafts = createContext<Map<string, unknown> | null>(null);

export function useResultDraft<T>(key: string, initial: T): [T, (value: T) => void] {
  const drafts = useContext(ResultDrafts);
  const [value, set] = useState<T>(() => drafts?.has(key) ? drafts.get(key) as T : initial);
  return [value, next => {
    drafts?.set(key, next);
    set(next);
  }];
}
