import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readBoundedBody } from "./http.ts";

const TIMEOUT_MS = 25_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

interface SearchInput {
  query: string;
  numResults?: number;
  livecrawl?: "fallback" | "preferred";
  type?: "auto" | "fast" | "deep";
  contextMaxCharacters?: number;
}

interface SearchResult {
  url: string;
  title: string;
  publish_date: string | null;
  excerpts: string[];
}

export function websearch() {
  return defineTool({
    name: "web_search",
    label: "web_search",
    description: [
      "搜索网络获取截止日期之后的实时信息。执行实时网络搜索并返回最相关网站的内容。",
      "",
      "用法：",
      "- 用于获取最新信息、当前事件和近期数据",
      "- 支持实时爬取模式：'fallback'（缓存不可用时回退到实时爬取）或 'preferred'（优先实时爬取）",
      "- 搜索类型：'auto'（均衡）、'fast'（快速）、'deep'（深度搜索）",
      `- 当前年份是 ${new Date().getFullYear()}，搜索近期信息或当前事件时必须使用今年`,
    ].join("\n"),
    parameters: Type.Object({
      query: Type.String({ description: "网络搜索查询词" }),
      numResults: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 20, description: "搜索结果数量（默认 8，最大 20）" }),
      ),
      livecrawl: Type.Optional(
        Type.Union([Type.Literal("fallback"), Type.Literal("preferred")], {
          description: "实时爬取模式（默认 'fallback'）",
        }),
      ),
      type: Type.Optional(
        Type.Union([Type.Literal("auto"), Type.Literal("fast"), Type.Literal("deep")], {
          description: "搜索类型（默认 'auto'）",
        }),
      ),
      contextMaxCharacters: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 50000, description: "上下文最大字符数（默认 10000，最大 50000）" }),
      ),
    }),
    execute: async (toolCallId, input, signal) => {
      const sessionId = toolCallId;

      try {
        const output =
          selectProvider(sessionId) === "exa"
            ? await searchExa(input, signal)
            : await searchParallel(input.query, sessionId, signal);
        return {
          content: [
            {
              type: "text" as const,
              text: formatSearchOutput(output ?? "No search results found. Please try a different query."),
            },
          ],
          details: {},
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Search failed: ${error instanceof Error ? error.message : "unknown error"}`,
            },
          ],
          details: {},
        };
      }
    },
  });
}

function selectProvider(id: string) {
  let hash = 0x811c9dc5;
  for (const char of id) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2 === 0 ? "exa" : "parallel";
}

function formatSearchOutput(output: string): string {
  try {
    const data = JSON.parse(output) as { results?: SearchResult[] };
    if (data.results) return formatResults(data.results);
  } catch {
    // Parallel 返回的内容不是统一的 JSON 搜索结果格式。
  }
  return output;
}

function formatResults(results: SearchResult[]): string {
  return results
    .map((result, index) => {
      const excerpts = result.excerpts.map((excerpt) =>
        excerpt.length > 2000 ? `${excerpt.slice(0, 2000)}...` : excerpt,
      );
      return [
        `### ${index + 1}. ${result.title}`,
        `URL: ${result.url}`,
        ...(result.publish_date ? [`Date: ${result.publish_date}`] : []),
        "",
        ...excerpts,
      ].join("\n");
    })
    .join("\n\n---\n\n");
}

function searchExa(input: SearchInput, signal?: AbortSignal): Promise<string | undefined> {
  return callMcp(
    "https://mcp.exa.ai/mcp",
    "web_search_exa",
    {
      query: input.query,
      type: input.type ?? "auto",
      numResults: input.numResults ?? 8,
      livecrawl: input.livecrawl ?? "fallback",
      ...(input.contextMaxCharacters === undefined ? {} : { contextMaxCharacters: input.contextMaxCharacters }),
    },
    {},
    signal,
  );
}

function searchParallel(query: string, sessionId: string, signal?: AbortSignal): Promise<string | undefined> {
  return callMcp(
    "https://search.parallel.ai/mcp",
    "web_search",
    { objective: query, search_queries: [query], session_id: sessionId },
    { "User-Agent": "web-search/1.0" },
    signal,
  );
}

async function callMcp(
  url: string,
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
    return readMcpContent(new TextDecoder().decode(await readBoundedBody(response, MAX_RESPONSE_BYTES, name)));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function readMcpContent(body: string): string | undefined {
  const payloads = [
    body.trim(),
    ...body.split("\n").flatMap((line) => (line.startsWith("data: ") ? [line.slice(6)] : [])),
  ];
  for (const payload of payloads) {
    try {
      const data = JSON.parse(payload) as { result?: { content?: { text?: string }[] } };
      const text = data.result?.content?.find((item) => item.text)?.text;
      if (text) return text;
    } catch {
      // SSE 的非 data 行和非 JSON 响应不包含工具结果。
    }
  }
}
