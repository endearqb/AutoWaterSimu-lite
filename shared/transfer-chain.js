import { Fault, ownValue } from "./document.js";

/** Check the engineer's chosen order without imposing a chain on unrelated transfer graphs.
 * @param {{nodes: {id:string}[], edges: {id:string,source:string,target:string,data?:{kind?:string,group?:string}}[],
 *  metadata?:{transfer_groups?:Record<string,{flux_g_h:Record<string,string>}>}}} graph
 * @param {string} groupId
 * @param {string[]} orderedNodes
 */
export function checkTransferChain(graph, groupId, orderedNodes) {
  const definition = ownValue(graph.metadata?.transfer_groups, groupId);
  const ids = new Set(graph.nodes.map(node => node.id));
  if (!definition || !Array.isArray(orderedNodes) || orderedNodes.length < 2 || orderedNodes.length > 160 ||
      new Set(orderedNodes).size !== orderedNodes.length || orderedNodes.some(id => !ids.has(id)))
    throw new Fault("INVALID_INPUT", 422, "选择已有传质组，并按工艺顺序提供 2–160 个不同的项目节点");
  const edges = graph.edges.filter(edge => edge.data?.kind === "transfer" && edge.data.group === groupId);
  const interfaces = orderedNodes.slice(1).map((target, index) => {
    const source = orderedNodes[index];
    return { source, target, edges:edges.filter(edge => edge.source === source && edge.target === target).map(edge => edge.id) };
  });
  const matched = new Set(interfaces.flatMap(pair => pair.edges));
  const unexpected = edges.filter(edge => !matched.has(edge.id)).map(({id,source,target}) => ({id,source,target}));
  return { group_id:groupId, interfaces, unexpected, components:Object.keys(definition.flux_g_h), unit:"g/h",
    passed:unexpected.length === 0 && interfaces.every(pair => pair.edges.length === 1) };
}
