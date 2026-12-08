const labels: Record<string, string> = {
  "flow.dataPanel.nodeNameHeader": "节点",
  "flow.dataPanel.volumeHeader": "容积 (m³)",
  "flow.dataPanel.empty": "没有节点",
  "flow.dataPanel.defaultNodeName": "未命名节点",
  "udm.panel.title": "自定义反应模型（UDM）",
};
export function useI18n() {
  return { t: (key: string) => labels[key] || key };
}
