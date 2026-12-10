/**
 * 火山引擎 · 豆包搜索 Global 版图搜图（SearchType=visual）客户端。
 *
 * 端点：POST https://open.feedcoopapi.com/search_api/global_search
 * 鉴权：Authorization: Bearer <API_KEY>（联网搜索控制台"按量后付费"页创建）
 *
 * 字段契约以火山引擎豆包搜索 Global 版官方文档为准：
 * https://docs.volcengine.com/docs/networked-search/doubao-search-global-edition
 * 注意：请求字段 Filter.IcpHostOnly（仅国内 ICP 备案站过滤）只对文搜（SearchType=web）生效，
 * visual 搜索传 Filter 会被拒绝（10400 "filter is not supported for visual search"），实测确认。
 * - ImageQuery.Url 与 ImageQuery.ImageBase64 二选一；Base64 必须是纯编码，不能带 data: 前缀。
 * - Query 为辅助文字，1-100 字符，不支持多词搜索；为空时仅按图检索。
 * - 响应 Documents[].Snippet[Type=image].Image.ImageUrl 是图片直链，
 *   Documents[].Url 是来源网页；Rank 只代表排序，不是可信度分数。
 */

const ENDPOINT = "https://open.feedcoopapi.com/search_api/global_search";

/** 请求整体超时（毫秒）；visual 搜索走同步返回，超时给足余量。 */
export const DOUBAO_TIMEOUT_MS = 30_000;

/** 单张图片原始字节数上限；Base64 后体积放大约 4/3，过大直接拒绝。 */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export class DoubaoError extends Error {}

export interface DoubaoVisualInput {
  /** 公网可访问的图片 URL；与 base64 二选一。 */
  url?: string;
  /** 纯 Base64 编码的图片内容（不带 data: 前缀）；与 url 二选一。 */
  base64?: string;
  /** 辅助文字，1-100 字符，不支持多词搜索。 */
  query?: string;
  /** 返回条数，默认 10，最大 20。 */
  docCount?: number;
}

export interface DoubaoMatch {
  /** 来源网页（搜索结果落地页）。 */
  page_url: string;
  title: string;
  /** 结果站点主机名。 */
  site: string;
  /** 命中图片直链。 */
  image_url?: string;
  /** 命中图片缩略图。 */
  thumbnail_url?: string;
  /** 网页文字摘要（截断后）。 */
  snippet?: string;
  /** 网页发布时间（ISO 字符串，无法解析时省略）。 */
  publish_time?: string;
}

export interface DoubaoVisualResult {
  /** 豆包报告的可返回总数（不等于本次条数）。 */
  total: number;
  matches: DoubaoMatch[];
}

interface DoubaoImageSnippet {
  Width?: number;
  Height?: number;
  ImageUrl?: string;
  Alt?: string;
  ThumbnailUrl?: { Tiny?: string; Small?: string; Medium?: string; Large?: string };
}

interface DoubaoSnippet {
  Type?: string;
  Text?: string;
  Image?: DoubaoImageSnippet;
}

interface DoubaoDocument {
  Rank?: number;
  Url?: string;
  Title?: string;
  Snippet?: DoubaoSnippet[];
  DocumentInfo?: { PublishTime?: string | number };
  HostInfo?: { Hostname?: string };
}

interface DoubaoResponse {
  ResponseMetadata?: { Error?: { Code?: string | number; Message?: string } };
  Result?: {
    TotalDocCount?: number;
    Documents?: DoubaoDocument[];
    ErrorCode?: string | number;
    ErrorMsg?: string;
  };
}

function parsePublishTime(value: string | number | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function normalizeDocument(doc: DoubaoDocument): DoubaoMatch | undefined {
  if (!doc.Url && !doc.Title) return undefined;
  const image = doc.Snippet?.find((item) => item.Type === "image" && item.Image?.ImageUrl)?.Image;
  const text = doc.Snippet?.find((item) => item.Type === "text" && item.Text)?.Text?.trim();
  const match: DoubaoMatch = {
    page_url: doc.Url ?? "",
    title: doc.Title?.trim() ?? "",
    // HostInfo.Hostname 缺失时退回从落地页 URL 解析主机名。
    site: doc.HostInfo?.Hostname || hostFromUrl(doc.Url ?? ""),
  };
  const thumbnail = image?.ThumbnailUrl;
  const thumbnailUrl = thumbnail?.Small ?? thumbnail?.Medium ?? thumbnail?.Tiny ?? thumbnail?.Large;
  const publishTime = parsePublishTime(doc.DocumentInfo?.PublishTime);
  if (typeof image?.ImageUrl === "string") match.image_url = image.ImageUrl;
  if (typeof thumbnailUrl === "string") match.thumbnail_url = thumbnailUrl;
  if (text) match.snippet = text.length > 300 ? `${text.slice(0, 300)}…` : text;
  if (publishTime !== undefined) match.publish_time = publishTime;
  return match;
}

export async function doubaoVisualSearch(
  apiKey: string,
  input: DoubaoVisualInput,
  signal: AbortSignal,
): Promise<DoubaoVisualResult> {
  if (!input.url && !input.base64) throw new DoubaoError("必须提供图片 URL 或 Base64 内容之一");

  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      Query: input.query ?? "",
      SearchType: "visual",
      DocCount: input.docCount ?? 10,
      ImageQuery: input.base64 ? { ImageBase64: input.base64 } : { Url: input.url },
    }),
    signal,
  });

  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 500);
    throw new DoubaoError(`豆包搜索返回 HTTP ${response.status}${text ? `：${text}` : ""}`);
  }

  const data = (await response.json().catch(() => undefined)) as DoubaoResponse | undefined;
  if (!data) throw new DoubaoError("豆包搜索响应不是有效的 JSON");

  const metadataError = data.ResponseMetadata?.Error;
  if (metadataError?.Code !== undefined || metadataError?.Message) {
    throw new DoubaoError(`豆包搜索失败：${metadataError?.Code ?? ""} ${metadataError?.Message ?? ""}`.trim());
  }

  const result = data.Result;
  if (!result) throw new DoubaoError("豆包搜索响应缺少 Result 字段");
  if (result.ErrorCode !== undefined && result.ErrorMsg) {
    throw new DoubaoError(`豆包搜索失败：${result.ErrorCode} ${result.ErrorMsg}`.trim());
  }

  const matches = (result.Documents ?? []).map(normalizeDocument).filter((item) => item !== undefined);
  return { total: result.TotalDocCount ?? matches.length, matches };
}
