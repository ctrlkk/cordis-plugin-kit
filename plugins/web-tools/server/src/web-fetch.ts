import { defineTool } from "@earendil-works/pi-coding-agent";
import { Parser } from "htmlparser2";
import TurndownService from "turndown";
import { Type } from "typebox";
import { readBoundedBody } from "./http.ts";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const ACCEPT = {
  markdown: "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1",
  text: "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1",
  html: "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1",
};

export function webfetch() {
  return defineTool({
    name: "web_fetch",
    label: "web_fetch",
    description: [
      "从 HTTP 或 HTTPS URL 获取内容，并以文本、Markdown 或 HTML 返回，默认 Markdown。",
      "",
      "用法：",
      "- 用于获取和分析指定网页内容；如有更专用的工具，优先使用专用工具",
      "- URL 必须是完整且有效的 HTTP 或 HTTPS 地址",
      "- 此工具只读，不会修改任何文件",
      "- 大型响应会被限制为 5 MiB",
    ].join("\n"),
    parameters: Type.Object({
      url: Type.String({ format: "uri", description: "要获取内容的 HTTP 或 HTTPS URL" }),
      format: Type.Optional(
        Type.Union([Type.Literal("text"), Type.Literal("markdown"), Type.Literal("html")], {
          description: "返回格式，默认 markdown",
        }),
      ),
      timeout: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 120, description: "超时秒数，最大 120 秒" })),
    }),
    execute: async (_toolCallId, { url: input, format = "markdown", timeout }, signal) => {
      const url = new URL(input);
      if (!/^https?:$/.test(url.protocol)) {
        return {
          content: [{ type: "text" as const, text: "网页获取失败：URL 必须使用 http:// 或 https:// 协议" }],
          details: {},
        };
      }

      const controller = new AbortController();
      const abort = () => controller.abort();
      const timer = setTimeout(abort, (timeout ?? 30) * 1000);
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });

      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
            Accept: ACCEPT[format],
            "Accept-Language": "en-US,en;q=0.9",
          },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`服务器返回 HTTP ${response.status}`);

        const contentType = response.headers.get("content-type") ?? "";
        const mime = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
        if (
          mime &&
          !mime.startsWith("text/") &&
          mime !== "application/json" &&
          !mime.endsWith("+json") &&
          mime !== "application/xml" &&
          !mime.endsWith("+xml") &&
          mime !== "application/javascript" &&
          mime !== "application/x-javascript"
        ) {
          throw new Error(`不支持获取 ${contentType} 类型的文件`);
        }

        const content = new TextDecoder().decode(await readBoundedBody(response, MAX_RESPONSE_BYTES, "web_fetch"));
        return {
          content: [
            {
              type: "text" as const,
              text: format === "html" || !contentType.includes("text/html") ? content : formatHtml(content, format),
            },
          ],
          details: {},
        };
      } catch (error) {
        const text = controller.signal.aborted
          ? "网页获取失败：请求超时或已取消"
          : `网页获取失败：${error instanceof Error ? error.message : "未知错误"}`;
        return { content: [{ type: "text" as const, text }], details: {} };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    },
  });
}

function formatHtml(html: string, format: "text" | "markdown"): string {
  if (format === "markdown") {
    const turndown = new TurndownService({
      headingStyle: "atx",
      hr: "---",
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
    });
    turndown.remove(["script", "style", "meta", "link"]);
    return turndown.turndown(html);
  }

  let text = "";
  let skipDepth = 0;
  const parser = new Parser({
    onopentag(name) {
      if (skipDepth > 0 || ["script", "style", "noscript", "iframe", "object", "embed"].includes(name)) skipDepth++;
    },
    ontext(input) {
      if (skipDepth === 0) text += input;
    },
    onclosetag() {
      if (skipDepth > 0) skipDepth--;
    },
  });
  parser.write(html);
  parser.end();
  return text.trim();
}
