import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { AgentTools, Workspace } from "message-contract";
import { Type } from "typebox";
import { z } from "zod";
import {
  applyConfigInput,
  configDefaults,
  configInputSchema,
  configSchema,
  type DoubaoConfig,
  snapshotOf,
} from "./config.ts";
import {
  createDoubaoCredentialsProvider,
  createImageModelCatalog,
  DOUBAO_IMAGE_RATIOS,
  DOUBAO_TIMEOUT_MS,
  DoubaoImageError,
  doubaoGenerateImage,
  MAX_IMAGE_BYTES,
  resolveImageModel,
} from "./doubao.ts";
import { loadReferenceImages, MAX_REFERENCE_IMAGE_MIB, MAX_REFERENCE_IMAGES } from "./reference-images.ts";

const REFERENCE_UPLOAD_TIMEOUT_MS = 120_000;

function requestSignal(abortSignal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "请求超时或已取消";
  if (error instanceof z.ZodError) return "豆包响应格式不符合预期";
  return error instanceof Error ? error.message : "未知错误";
}

// ---------------------------------------------------------------- 工具结果结构

type ToolImage = {
  index: number;
  path: string;
  width?: number;
  height?: number;
  without_watermark: boolean;
};

type ToolGenerateResult = {
  prompt: string;
  model: string;
  ratio: string;
  memory_type: DoubaoConfig["memory_type"];
  total: number;
  images: ToolImage[];
  errors: { index: number; error: string }[];
  watermark_lookup_failed: boolean;
};

type ToolResult = { error: string } | ToolGenerateResult;

// ---------------------------------------------------------------- Markdown 渲染

function markdownText(value: unknown): string {
  return typeof value === "string" ? value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ") : "";
}

function renderGenerate(result: ToolGenerateResult): string {
  const { images, errors } = result;
  const withoutWatermark = images.filter((image) => image.without_watermark).length;
  const lines = [
    "## 豆包生成图片完成",
    "",
    `- 提示词：${markdownText(result.prompt)}`,
    `- 请求模型：${markdownText(result.model)}`,
    `- 请求比例：${result.ratio === "auto" ? "自动" : result.ratio}`,
    `- 生成张数：${result.total}`,
  ];
  if (result.watermark_lookup_failed) {
    lines.push("- 豆包水印下载接口不可用，已回退到默认图片地址。");
  } else if (images.length > 0) {
    lines.push(`- 已使用豆包无水印下载地址：${withoutWatermark}/${images.length} 张。`);
  }
  lines.push("", "### 已下载图片", "");
  if (images.length === 0) lines.push("没有成功下载图片。");
  else
    lines.push(
      ...images.map((image) => {
        const dimension = image.width && image.height ? `（${image.width} × ${image.height}）` : "";
        return `- 第 ${image.index + 1} 张${dimension}：\`${markdownText(image.path)}\``;
      }),
    );
  if (errors.length) {
    lines.push(
      "",
      "### 下载失败",
      "",
      ...errors.map((item) => `- 第 ${item.index + 1} 张：${markdownText(item.error)}`),
    );
  }
  return lines.join("\n");
}

function renderResult(result: ToolResult): string {
  if ("error" in result) return `## 豆包画图失败\n\n${result.error}`;
  return renderGenerate(result);
}

function toolResult(result: ToolResult) {
  return { content: [{ type: "text" as const, text: renderResult(result) }], details: result };
}

// ---------------------------------------------------------------- 工具定义

const SESSION_NOTE = "请先在 WebUI 的豆包画图页面填写豆包网页版 Cookie 中的 sessionid。";

function doubaoImage(
  workspace: Workspace,
  log: Logger,
  config: () => DoubaoConfig,
  getCredentials: ReturnType<typeof createDoubaoCredentialsProvider>,
  getImageModels: ReturnType<typeof createImageModelCatalog>,
) {
  return defineTool({
    name: "doubao_image",
    label: "doubao_image",
    description: [
      "用配置中的豆包生图模型根据提示词生成图片，自动下载到本地缓存。",
      "",
      "prompt 建议用中文或英文详细描述画面主体、风格、构图与细节，豆包对中文理解最好。",
      `ratio 可选：${DOUBAO_IMAGE_RATIOS.join("、")}。省略或传 auto 时，可在 prompt 中描述所需比例；未指定时由豆包选择。`,
      `reference_images 可选：按提示词引用顺序提供工作区内的图片路径（支持用户上传后落在 cache/ 的图片），最多 ${MAX_REFERENCE_IMAGES} 张。`,
      "下载水印遵循豆包账号的「AI 生成水印管理」设置。",
      "",
      SESSION_NOTE,
    ].join("\n"),
    parameters: Type.Object({
      prompt: Type.String({
        minLength: 1,
        maxLength: 2000,
        pattern: "\\S",
        description: "画面描述提示词，详细描述主体、风格、构图等",
      }),
      ratio: Type.Optional(
        Type.Union(
          DOUBAO_IMAGE_RATIOS.map((ratio) => Type.Literal(ratio)),
          { description: "画面比例，默认 auto（参考提示词，由豆包选择）" },
        ),
      ),
      reference_images: Type.Optional(
        Type.Array(Type.String({ minLength: 1, pattern: "\\S" }), {
          maxItems: MAX_REFERENCE_IMAGES,
          description: `参考图路径列表（Agent 工作区内的相对路径或绝对路径），支持 PNG、APNG、JPEG、WebP，每张最多 ${MAX_REFERENCE_IMAGE_MIB} MiB`,
        }),
      ),
    }),
    async execute(_toolCallId, { prompt, ratio, reference_images = [] }, abortSignal) {
      const signal = requestSignal(
        abortSignal,
        DOUBAO_TIMEOUT_MS + (reference_images.length ? REFERENCE_UPLOAD_TIMEOUT_MS : 0),
      );
      let memoryType: DoubaoConfig["memory_type"] | undefined;
      try {
        const current = config();
        memoryType = current.memory_type;
        if (!current.sessionid) {
          throw new DoubaoImageError(`尚未登录豆包。${SESSION_NOTE}`);
        }
        const referenceImages = await loadReferenceImages(workspace.root, reference_images, signal);
        const credentials = await getCredentials(current.sessionid);
        signal.throwIfAborted();
        const models = await getImageModels(credentials);
        signal.throwIfAborted();
        const model = resolveImageModel(models, current.model);
        const generated = await doubaoGenerateImage(
          credentials,
          { prompt, ratio, model: model.key, memory_type: current.memory_type, referenceImages },
          signal,
        );

        const images: ToolImage[] = [];
        const errors: { index: number; error: string }[] = [];
        for (const [index, image] of generated.images.entries()) {
          try {
            const cached = await workspace.downloadToCache(image.url, {
              limit: MAX_IMAGE_BYTES,
              signal,
            });
            images.push({
              index,
              path: cached.realPath,
              width: image.width,
              height: image.height,
              without_watermark: image.withoutWatermark,
            });
          } catch (error) {
            if (signal.aborted) break;
            log.error("豆包图片下载失败", {
              event: "doubao_image.download_failed",
              index,
              reason: error instanceof Error ? error.message : String(error),
            });
            errors.push({ index, error: failure(error, signal) });
          }
        }

        return toolResult({
          prompt,
          model: model.label,
          ratio: generated.ratio,
          memory_type: current.memory_type,
          total: generated.images.length,
          images,
          errors,
          watermark_lookup_failed: generated.watermarkLookupFailed,
        });
      } catch (error) {
        log.error("豆包生图失败", {
          event: "doubao_image.failed",
          memory_type: memoryType,
          ...(error instanceof DoubaoImageError ? error.upstream : undefined),
          reason: error instanceof Error ? error.message : String(error),
        });
        return toolResult({ error: `豆包生图失败：${failure(error, signal)}` });
      }
    },
  });
}

// ---------------------------------------------------------------- 插件入口

export default {
  name: "doubao-image",
  // 工具本身不强依赖 webui，但配置登录凭证需要 webui 服务。
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger: Logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: configDefaults,
    });
    const getCredentials = createDoubaoCredentialsProvider();
    const getImageModels = createImageModelCatalog();
    async function readSnapshot(current: DoubaoConfig) {
      if (!current.sessionid) return snapshotOf(current);
      try {
        return snapshotOf(current, await getImageModels(await getCredentials(current.sessionid)));
      } catch (error) {
        return snapshotOf(current, [], error instanceof DoubaoImageError ? error.message : "无法读取豆包生图模型列表");
      }
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    // 快照不返回凭证明文；前端密码框留空即表示保持原值。
    app.get("/", async (c) => c.json(await readSnapshot(config.get())));
    app.put("/config", async (c) => {
      const parsed = configInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        const error =
          field === "sessionid" ? "sessionid 不能超过 500 字符，且不能包含空白、分号或逗号。" : "豆包画图配置无效。";
        return c.json({ error }, 400);
      }
      const next = config.update((previous) => applyConfigInput(previous, parsed.data));
      logger.info("豆包画图配置已更新", {
        event: "config.updated",
        session_configured: Boolean(next.sessionid),
        memory_type: next.memory_type,
      });
      return c.json(await readSnapshot(next));
    });

    ctx.inject(["agentTools", "workspace"], (scope) => {
      const tools = scope.agentTools as AgentTools;
      const unregister = [
        // 配置每次调用即时读取，保存后立即生效。
        doubaoImage(scope.workspace, logger, () => config.get(), getCredentials, getImageModels),
      ].map((tool) => tools.register(tool));
      logger.info("豆包画图工具已注册", { event: "tools.registered", tools: ["doubao_image"] });
      scope.effect(() => () => {
        for (const dispose of unregister) dispose();
        logger.info("豆包画图工具已注销", { event: "tools.unregistered" });
      });
    });

    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
