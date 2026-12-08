import { createContext, useContext } from "react";

export type HoverContextValue = {
  hoveredNodeId: string | null;
};

export const HoverContext = createContext<HoverContextValue>({
  hoveredNodeId: null,
});

export const useHoveredNodeId = () => {
  return useContext(HoverContext).hoveredNodeId;
};

/** The edge under the pointer; hovering a transfer edge highlights every edge of its group. */
export type HoveredEdge = { id: string; group: string | null } | null;
export const EdgeHoverContext = createContext<HoveredEdge>(null);
export const EdgeFocusContext = createContext<string | null>(null);
