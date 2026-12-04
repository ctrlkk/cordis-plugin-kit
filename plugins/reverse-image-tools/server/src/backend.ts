import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { AgentTools, Workspace } from "message-contract";
import { Type } from "typebox";
import { applyConfigInput, configDefaults, configInputSchema, configSchema, snapshotOf } from "./config.ts";
import { DOUBAO_TIMEOUT_MS, DoubaoError, doubaoVisualSearch, MAX_IMAGE_BYTES } from "./doubao.ts";

function requestSignal(abortSignal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "请求超时或已取消";
  return error instanceof Error ? error.message : "未知错误";
}

// ---------------------------------------------------------------- 工具结果结构

type ToolMatch = {
  page_url: string;
  title: string;
  site: string;
  image_url?: string;
  thumbnail_url?: string;
  snippet?: string;
  publish_time?: string;
};

type ToolResult =
  | { error: string }
  | {
      provider: "doubao_search";
      image_kind: "url" | "file";
      query: string;
      total: number;
      matches: ToolMatch[];
    };

function toolResult(result: ToolResult) {
  return { content: [{ type: "text" as const, text: renderResult(result) }], details: result };
}

// ---------------------------------------------------------------- Markdown 渲染

function markdownText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ");
}

function markdownLink(label: string, url: string): string {
  const text = markdownText(label);
  const href = markdownText(url);
  return href ? `[${text || href}](${href})` : text;
}

function renderResult(result: ToolResult): string {
  if ("error" in result) {
    return `## 以图搜图失败\n\n${result.error}`;
  }
  const source = result.image_kind === "url" ? "公网图片 URL" : "本地图片文件";
  const lines = [
    "## 以图搜图结果（豆包搜索）",
    "",
    `- 查询图片：${source}`,
    ...(result.query ? [`- 辅助关键词：${markdownText(result.query)}`] : []),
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

// ---------------------------------------------------------------- 图片输入解析

interface ImageInput {
  kind: "url" | "file";
  /** 传给豆包的值：URL 原样；本地文件为纯 Base64。 */
  value: string;
}

async function resolveImageInput(workspace: Workspace, raw: string): Promise<ImageInput> {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: "url", value: trimmed };
  }

  // 本地路径：支持绝对路径与相对工作区根目录的路径。
  const candidates = [trimmed, join(workspace.root, trimmed)];
  for (const candidate of candidates) {
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(candidate);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    if (info.size > MAX_IMAGE_BYTES) {
      throw new DoubaoError(`图片太大（${Math.round(info.size / 1024 / 1024)} MiB），上限 15 MiB，请压缩后再试`);
    }
    const buffer = await readFile(candidate);
    return {
      kind: "file",
      // 纯 Base64，不带 data: 前缀——豆包 ImageQuery.ImageBase64 的要求。
      value: buffer.toString("base64"),
    };
  }
  throw new DoubaoError(`找不到本地图片文件：${trimmed}（支持绝对路径、工作区相对路径，或无防盗链的公网 http(s) URL）`);
}

// ---------------------------------------------------------------- 工具定义

const NO_KEY_NOTE =
  "未配置豆包搜索 API Key：请在 WebUI 的「以图搜图」页面配置火山引擎 API Key（联网搜索控制台 → 按量后付费 → 创建 API Key）。";

function reverseImageSearch(logger: Logger, workspace: Workspace, getApiKey: () => string) {
  return defineTool({
    name: "reverse_image_search",
    label: "reverse_image_search",
    description: [
      "以图搜图：把一张图片拿到公开互联网上检索，返回它的相似图片、命中图片直链与来源网页。",
      "",
      "图片输入（image，二选一）：",
      "- 本地图片路径：绝对路径或工作区相对路径，直接 Base64 上传，不需要公网图床；",
      "- 公网 http(s) URL：必须无需登录、无防盗链即可直接访问；受限图片请先下载到本地再传路径。",
      "",
      "行为说明：",
      "- 结果以视觉相似为主，不保证精确匹配或最早出处；精确溯源需结合页面内容人工判断；",
      "- query 是可选辅助文字（1-100 字符，不支持多词搜索），通常留空仅按图检索；",
      "- 结果按相似度排序返回，没有可靠的相似度分数；图片会被发送到火山引擎豆包搜索服务。",
    ].join("\n"),
    parameters: Type.Object({
      image: Type.String({
        minLength: 1,
        maxLength: 2000,
        pattern: "\\S",
        description: "图片本地路径（绝对或工作区相对）或公网 http(s) 图片 URL",
      }),
      query: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: 100,
          description: "可选辅助文字（单个词），留空则仅按图检索",
        }),
      ),
      doc_count: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 20, description: "最多返回多少条结果，默认 10，最大 20" }),
      ),
    }),
    async execute(_toolCallId, { image, query, doc_count }, abortSignal) {
      const signal = requestSignal(abortSignal, DOUBAO_TIMEOUT_MS);
      const apiKey = getApiKey();
      if (!apiKey) {
        return toolResult({ error: `以图搜图不可用。${NO_KEY_NOTE}` });
      }
      try {
        const input = await resolveImageInput(workspace, image);
        const result = await doubaoVisualSearch(
          apiKey,
          input.kind === "url"
            ? { url: input.value, query, docCount: doc_count }
            : { base64: input.value, query, docCount: doc_count },
          signal,
        );
        return toolResult({
          provider: "doubao_search",
          image_kind: input.kind,
          query: query ?? "",
          total: result.total,
          matches: result.matches,
        });
      } catch (error) {
        logger.error("豆包图搜图失败", {
          event: "reverse_image_search.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: failure(error, signal) });
      }
    },
  });
}

// ---------------------------------------------------------------- 插件入口

export default {
  name: "reverse-image-tools",
  // 工具本身不强依赖 webui，但 API Key 配置页面需要 webui 服务。
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger: Logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: configDefaults,
    });
    // 每次请求即时读取配置中的 API Key，保存配置后立即生效。
    const getApiKey = () => config.get().api_key;

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    // 快照不返回 Key 明文；前端密码框留空即表示保持原值。
    app.get("/", (c) => c.json(snapshotOf(config.get())));
    app.put("/config", async (c) => {
      const parsed = configInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ error: "配置无效：API Key 不能超过 256 字符，且不能包含空白或分号。" }, 400);
      }
      const next = config.update((previous) => applyConfigInput(previous, parsed.data));
      logger.info("以图搜图配置已更新", {
        event: "config.updated",
        key_configured: snapshotOf(next).key_configured,
      });
      return c.json(snapshotOf(next));
    });

    ctx.inject(["agentTools", "workspace"], (scope) => {
      const tools = scope.agentTools as AgentTools;
      const dispose = tools.register(reverseImageSearch(logger, scope.workspace, getApiKey));
      logger.info("以图搜图工具已注册", { event: "tools.registered", tools: ["reverse_image_search"] });
      scope.effect(() => () => {
        dispose();
        logger.info("以图搜图工具已注销", { event: "tools.unregistered" });
      });
    });

    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
