import type { DoubaoVisualResult } from "./doubao.ts";

function markdownText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ");
}

function markdownLink(label: string, url: string): string {
  const text = markdownText(label);
  const href = markdownText(url);
  return href ? `[${text || href}](${href})` : text;
}

export function renderSearchResult(result: DoubaoVisualResult, imageKind: "url" | "file", query: string): string {
  const source = imageKind === "url" ? "公网图片 URL" : "本地图片文件";
  const lines = [
    "## 以图搜图结果（豆包搜索）",
    "",
    `- 查询图片：${source}`,
    ...(query ? [`- 辅助关键词：${markdownText(query)}`] : []),
    `- 可返回总数：${result.total}（本次 ${result.matches.length} 条）`,
  ];
  if (result.matches.length === 0) {
    return [
      ...lines,
      "",
      "没有找到相似图片；豆包图搜图以视觉相似为主，换一张清晰度更高的图片或去掉辅助关键词重试。",
    ].join("\n");
  }
  lines.push(
    "",
    ...result.matches.flatMap((match, index) => {
      const title = markdownLink(match.title || match.page_url, match.page_url);
      const details = [
        match.site ? `站点：${match.site}` : undefined,
        match.image_url ? `命中图片：${markdownLink("原图", match.image_url)}` : undefined,
        match.publish_time ? `发布时间：${match.publish_time}` : undefined,
        match.snippet ? `摘要：${markdownText(match.snippet)}` : undefined,
      ].filter(Boolean);
      return [`${index + 1}. ${title}`, ...details.map((detail) => `   - ${detail}`)];
    }),
  );
  return lines.join("\n");
}
