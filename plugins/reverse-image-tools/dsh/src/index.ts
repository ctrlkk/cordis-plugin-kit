import type { Context } from "@deepseek-ai/cordis";
import { defineTool, ToolArgsError } from "@deepseek-ai/dsh-tools";
import { DOUBAO_TIMEOUT_MS, doubaoVisualSearch } from "../../core/doubao.ts";
import { renderSearchResult } from "../../core/render.ts";

export const name = "cordis-image-search";
export const inject = ["tools"];

export function apply(ctx: Context) {
  ctx.tools.register(
    defineTool({
      name: "reverse_image_search",
      description:
        "用一张公网图片检索视觉相似图片与来源网页。不保证精确匹配或最早出处；图片 URL 会发送到火山引擎豆包搜索服务。",
      timeoutMs: DOUBAO_TIMEOUT_MS,
      parameters: {
        image_url: {
          type: "string",
          required: true,
          description: "无需登录即可访问的公网 HTTP(S) 图片直链。首版不支持本地路径和附件。",
        },
        query: { type: "string", description: "可选辅助关键词（单个词，最多 100 字符），通常留空。" },
        doc_count: { type: "integer", description: "返回结果数量，1～20，默认 10。" },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            total: { type: "integer", required: true, description: "服务报告的总数" },
            matches: {
              type: "array",
              required: true,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  page_url: { type: "string", required: true },
                  title: { type: "string", required: true },
                  site: { type: "string", required: true },
                  image_url: { type: "string" },
                  thumbnail_url: { type: "string" },
                  snippet: { type: "string" },
                  publish_time: { type: "string" },
                },
              },
            },
          },
        },
        render: ({ query }, result) => [{ type: "text", text: renderSearchResult(result, "url", query?.trim() ?? "") }],
      },
      async execute({ image_url, query, doc_count }, { signal }) {
        const source = image_url.trim();
        const url = /^https?:\/\//i.test(source) && source.length <= 2000 ? URL.parse(source) : null;
        if (!url || url.username || url.password) {
          throw new ToolArgsError(["image_url 必须是无需认证、长度不超过 2000 字符的公网 HTTP(S) 图片直链。"]);
        }
        const keyword = query?.trim();
        if (keyword && keyword.length > 100) {
          throw new ToolArgsError(["query 不能超过 100 字符。"]);
        }
        if (doc_count !== undefined && (doc_count < 1 || doc_count > 20)) {
          throw new ToolArgsError(["doc_count 必须在 1～20 之间。"]);
        }
        const apiKey = process.env.DOUBAO_SEARCH_API_KEY?.trim();
        if (!apiKey) {
          throw new Error("未配置豆包搜索 API Key。请设置 DOUBAO_SEARCH_API_KEY 后重新启动 DSH。");
        }

        try {
          return await doubaoVisualSearch(apiKey, { url: source, query: keyword, docCount: doc_count }, signal);
        } catch {
          signal.throwIfAborted();
          // 上游错误正文可能包含请求数据，不写入 DSH 会话。
          throw new Error("豆包搜索请求失败。请检查 API Key、服务权限和网络连接。");
        }
      },
    }),
  );
}
