// Node choices for a dropdown, named as on the canvas. Two nodes sharing a name are told apart
// by their kind, and only when that is not enough by their ID.
import type { GraphNode as Full } from "./canvasGraph";
import { nodeKindLabels } from "../shared/vocabulary.js";
type GraphNode = Pick<Full, "id" | "type" | "data">;


/** Choices for `only` (default: all nodes), disambiguated against every node in the project. */
export function nodeChoices(nodes: GraphNode[], only: GraphNode[] = nodes, kinds: Record<string, string> = nodeKindLabels()) {
  const name = (n: GraphNode) => String(n.data.label || n.id);
  const count = (key: (n: GraphNode) => string, n: GraphNode) => nodes.filter((m) => key(m) === key(n)).length;
  const withKind = (n: GraphNode) => name(n) + " · " + (kinds[n.type] ?? n.type);
  return only.map((n) => ({
    id: n.id,
    label: count(name, n) === 1 ? name(n) : count(withKind, n) === 1 ? withKind(n) : withKind(n) + " · " + n.id,
  }));
}
