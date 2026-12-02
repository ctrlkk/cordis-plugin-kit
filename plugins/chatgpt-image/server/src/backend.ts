import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { AgentTools, Workspace } from "message-contract";
import { Type } from "typebox";
import { z } from "zod";
import type { ChatGPTSnapshot } from "../../shared/config.ts";
import { ChatGPTImageError, generateChatGPTImage, safeErrorDetail } from "./chatgpt.ts";
import { createCodexAuth } from "./codex-auth.ts";
import { applyConfigInput, configDefaults, configInputSchema, configSchema, snapshotOf } from "./config.ts";
import { loadReferenceImages } from "./reference-images.ts";

const TIMEOUT_MS = 5 * 60_000;
const callbackSchema = z.object({ url: z.string().trim().min(1).max(8000) });

function requestSignal(abortSignal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "请求超时或已取消";
  return error instanceof Error ? error.message : "未知错误";
}

// ---------------------------------------------------------------- 工具结果结构

type ToolImage = { index: number; path: string };

type ToolGenerateResult = {
  prompt: string;
  total: number;
  images: ToolImage[];
  text: string;
};

type ToolResult = { error: string } | ToolGenerateResult;

// ---------------------------------------------------------------- Markdown 渲染

function markdownText(value: unknown): string {
  return typeof value === "string" ? value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ") : "";
}

function renderGenerate(result: ToolGenerateResult): string {
  const lines = [
    "## ChatGPT 生成图片完成",
    "",
    `- 提示词：${markdownText(result.prompt)}`,
    `- 生成张数：${result.total}`,
    "",
    "### 已保存图片",
    "",
  ];
  if (result.images.length === 0) lines.push("没有生成图片。");
  else
    lines.push(
      ...result.images.map(
        (image) => `- 第 ${image.index + 1} 张：\`${markdownText(image.path)}\`\n  - ![生成的图片](<${image.path}>)`,
      ),
    );
  lines.push("", "### 文本信息", "", result.text || "无");
  return lines.join("\n");
}

function renderResult(result: ToolResult): string {
  if ("error" in result)
    return `## ChatGPT 画图失败\n\n${result.error}\n\n请求可能已提交，请勿自动重试，以免重复消耗额度。`;
  return renderGenerate(result);
}

function toolResult(result: ToolResult) {
  return { content: [{ type: "text" as const, text: renderResult(result) }], details: result };
}

// ---------------------------------------------------------------- 工具定义

const SESSION_NOTE = "请先在 WebUI 的 ChatGPT 画图页面登录 Codex 或配置 access token。";

function chatgptImage(workspace: Workspace, log: Logger, getToken: (signal: AbortSignal) => Promise<string>) {
  return defineTool({
    name: "chatgpt_image",
    label: "chatgpt_image",
    description: [
      "使用 ChatGPT 订阅的 Codex 额度根据提示词生成或编辑图片，结果保存到工作区。",
      "",
      "prompt 建议详细描述要生成的图像，以及如何使用参考图。",
      "reference_images 可选：按提示词引用顺序提供工作区内的图片路径，支持 PNG、JPEG、WebP 和 GIF。",
      "",
      SESSION_NOTE,
    ].join("\n"),
    parameters: Type.Object({
      prompt: Type.String({
        minLength: 1,
        maxLength: 4000,
        pattern: "\\S",
        description: "画面描述提示词，详细描述主体、风格、构图等",
      }),
      reference_images: Type.Optional(
        Type.Array(Type.String({ minLength: 1, pattern: "\\S" }), {
          description: "参考图路径列表（Agent 工作区内的相对路径或绝对路径），支持 PNG、JPEG、WebP 和 GIF",
        }),
      ),
    }),
    async execute(_toolCallId, { prompt, reference_images = [] }, abortSignal) {
      const signal = requestSignal(abortSignal, TIMEOUT_MS);
      let token = "";
      try {
        if (!prompt.trim()) throw new ChatGPTImageError("图片描述不能为空");
        token = await getToken(signal);
        const referenceImages = await loadReferenceImages(workspace.root, reference_images, signal);
        const { images, text } = await generateChatGPTImage({
          prompt,
          token,
          referenceImages,
          signal,
        });

        const saved: ToolImage[] = [];
        if (images.length) {
          const directory = join(workspace.root, "generated-images");
          await mkdir(directory, { recursive: true });
          for (const image of images) {
            const path = join(directory, `${randomUUID()}.png`);
            await writeFile(path, image, { flag: "wx" });
            saved.push({ index: saved.length, path });
          }
        }

        return toolResult({ prompt, total: images.length, images: saved, text: text ?? "" });
      } catch (error) {
        const reason = safeErrorDetail(failure(error, signal), token, "");
        log.error("ChatGPT 生图失败", {
          event: "chatgpt_image.failed",
          reason: safeErrorDetail(reason, "", prompt),
        });
        return toolResult({ error: `ChatGPT 生图失败：${reason}` });
      }
    },
  });
}

// ---------------------------------------------------------------- 插件入口

export default {
  name: "chatgpt-image",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger: Logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: configDefaults,
    });
    const codex = createCodexAuth(dataDir, process.env.CHATGPT_IMAGE_PI_AUTH_PATH?.trim());

    async function snapshot(): Promise<ChatGPTSnapshot> {
      const oauth = await codex.status();
      return { ...snapshotOf(config.get()), oauth };
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    // 快照不返回凭证明文；前端密码框留空即表示保持原值。
    app.get("/", async (c) => c.json(await snapshot()));
    app.put("/config", async (c) => {
      const parsed = configInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ error: "ChatGPT 画图配置无效：凭证不能包含空白或分号。" }, 400);
      }
      const next = config.update((previous) => applyConfigInput(previous, parsed.data));
      logger.info("ChatGPT 画图配置已更新", {
        event: "config.updated",
        token_configured: Boolean(next.token),
      });
      return c.json(await snapshot());
    });
    app.put("/oauth/login", async (c) => {
      const method = c.req.query("method") ?? "browser";
      if (method !== "browser" && method !== "device_code") {
        return c.json({ error: "不支持的 Codex 登录方式。" }, 400);
      }
      const pending = codex.startLogin(method);
      if (!pending) return c.json({ error: "当前无法发起新的 Codex 登录。" }, 409);
      const authorization = await pending;
      const current = await snapshot();
      if (!authorization) return c.json({ error: current.oauth.error || "Codex 登录已取消。" }, 409);
      return c.json({ ...current, authorization });
    });
    app.put("/oauth/login/:id/callback", async (c) => {
      const parsed = callbackSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "请粘贴完整的 Codex 回调 URL。" }, 400);
      const result = codex.submitCallback(c.req.param("id"), parsed.data.url);
      if (result === "invalid") return c.json({ error: "回调 URL 无效或与本次登录不匹配。" }, 400);
      if (result === "inactive") return c.json({ error: "当前没有等待回调的 Codex 登录。" }, 409);
      return c.json(await snapshot());
    });
    app.delete("/oauth/login/:id", async (c) => {
      codex.cancelLogin(c.req.param("id"));
      return c.json(await snapshot());
    });
    app.delete("/oauth", async (c) => {
      try {
        if (!(await codex.logout())) return c.json({ error: "当前无法清除 Codex 授权。" }, 409);
      } catch (error) {
        return c.json({ error: error instanceof ChatGPTImageError ? error.message : "无法清除 Codex 授权。" }, 500);
      }
      return c.json(await snapshot());
    });

    ctx.inject(["agentTools", "workspace"], (scope) => {
      const tools = scope.agentTools as AgentTools;
      const unregister = tools.register(
        chatgptImage(scope.workspace, logger, async (signal) => {
          const token = (await codex.accessToken(signal)) ?? config.get().token;
          if (!token) throw new ChatGPTImageError(`尚未配置 ChatGPT 凭证。${SESSION_NOTE}`);
          return token;
        }),
      );
      logger.info("ChatGPT 画图工具已注册", { event: "tools.registered", tools: ["chatgpt_image"] });
      scope.effect(() => () => {
        unregister();
        logger.info("ChatGPT 画图工具已注销", { event: "tools.unregistered" });
      });
    });

    ctx.effect(() => codex.stop);
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
