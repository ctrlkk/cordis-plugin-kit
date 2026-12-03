import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { CapabilityPart, ChannelPart, ChannelReplyContext, ReplyOutput, StickerPart } from "message-contract";
import {
  composeReply,
  createAgentCapabilities,
  createStickerStore,
  DEFAULT_SPLITTER_CONFIG,
  INLINE_MEDIA_LIMIT,
} from "message-kit";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { replyOneBot } from "../../../onebot/server/src/reply.ts";
import { createStickerCapability } from "../../../pi-agent/server/src/capabilities/sticker.ts";
import { deliverReply } from "../src/reply-delivery.ts";

function createOptions() {
  const logger = { error: vi.fn() };
  return { capabilities: createAgentCapabilities(), logger: logger as unknown as Logger & typeof logger, delayMs: 0 };
}

function createContext(
  platform: ChannelReplyContext["platform"],
  conversationType: ChannelReplyContext["conversationType"] = "private",
) {
  return {
    platform,
    conversationType,
    selfId: "bot",
    reply: vi.fn(async (_parts: readonly ChannelPart[]) => undefined),
    sendFile: vi.fn(async (_path: string, _name: string) => undefined),
    setTyping: vi.fn(async () => () => undefined),
  } satisfies ChannelReplyContext;
}

describe("deliverReply", () => {
  test("按序发送文字、媒体引用和显式附件，并单独发送表情包", async () => {
    const ctx = createContext("weixin");
    const options = createOptions();
    const sticker = { type: "sticker", href: "C:/stickers/贴纸.png", raw: "[贴纸]", alt: "贴纸" } as const;
    options.capabilities.register({ name: "sticker", standalone: true, resolve: async () => [sticker] });
    const output: ReplyOutput = {
      groups: [
        ["你好", { type: "capability", name: "sticker", raw: "[贴纸]", data: { name: "贴纸" } }],
        [{ type: "image", href: "image.png", alt: "", raw: "![](image.png)" }],
        [{ type: "video", href: "video.mp4", raw: "![](video.mp4)" }],
        [{ type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" }],
        ["再见"],
      ],
    };

    await deliverReply(output, ctx, options);
    expect(ctx.reply.mock.calls.map(([parts]) => parts)).toEqual([
      ["你好"],
      [sticker],
      [{ type: "image", href: "image.png", alt: "", raw: "![](image.png)" }],
      [{ type: "video", href: "video.mp4", raw: "![](video.mp4)" }],
      [{ type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" }],
      ["再见"],
    ]);
    expect(ctx.sendFile).not.toHaveBeenCalled();
  });

  test.each([true, false])("贴纸或其回退原文独占一条消息（文件存在：%s）", async (exists) => {
    const directory = await mkdtemp(join(tmpdir(), "reply-stickers-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const store = createStickerStore(directory);
    if (exists) await store.add("晚安", "晚安", new File([Uint8Array.of(1)], "晚安.png"));
    const sticker = createStickerCapability(store);
    const options = createOptions();
    options.capabilities.register(sticker);
    const output = composeReply(
      "晚安啦[晚安]明天见",
      { removeBracketedNarration: true, splitter: DEFAULT_SPLITTER_CONFIG },
      [{ name: sticker.name, syntax: sticker.syntax! }],
    );
    const ctx = createContext("weixin");

    await deliverReply(output, ctx, options);

    const href = join(directory, "晚安.png").replaceAll("\\", "/");
    expect(ctx.reply.mock.calls.map(([parts]) => parts)).toEqual([
      ["晚安啦"],
      [exists ? { type: "sticker", href, raw: "[晚安]", alt: "[晚安]" } : "[晚安]"],
      ["明天见"],
    ]);
  });

  test("OneBot 用贴纸 alt 作为图片摘要，且超过内联大小上限的表情不改为文件发送", async () => {
    const { logger } = createOptions();
    const part: StickerPart = { type: "sticker", href: "C:/stickers/晚安.png", raw: "[晚安]", alt: "[晚安]" };
    const file = new File([new Uint8Array(INLINE_MEDIA_LIMIT + 1)], "晚安.png", { type: "image/png" });
    const url = "data:image/png;base64,AA==";
    const replyMedia = {
      openMedia: vi.fn(async () => ({ filePath: part.href, fileName: file.name, file })),
      readDataUrl: vi.fn(async () => url),
    };
    const reply = vi.fn();

    await replyOneBot({ reply, event: {} as never, client: {} as never }, [part], replyMedia, logger);

    expect(replyMedia.openMedia).toHaveBeenCalledExactlyOnceWith(part, undefined);
    expect(replyMedia.readDataUrl).toHaveBeenCalledExactlyOnceWith(file);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ type: "image", data: { url, sub_type: 1, summary: "[晚安]" } });
  });

  test("未注册的能力片段按原文留在所在组", async () => {
    const ctx = createContext("onebot");
    const part: CapabilityPart = { type: "capability", name: "missing", raw: "[未知]", data: null };

    await deliverReply({ groups: [["前", part, "后"]] }, ctx, createOptions());

    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith(["前", "[未知]", "后"]);
  });

  test("非独立能力的解析结果留在原组，片段按出现顺序逐个解析", async () => {
    const ctx = createContext("onebot");
    const options = createOptions();
    const order: string[] = [];
    options.capabilities.register({
      name: "inline",
      async resolve(data: string) {
        order.push(`开始${data}`);
        await Promise.resolve();
        order.push(`完成${data}`);
        return [data, "!"];
      },
    });
    const first: CapabilityPart = { type: "capability", name: "inline", raw: "[一]", data: "一" };
    const second: CapabilityPart = { ...first, raw: "[二]", data: "二" };

    await deliverReply({ groups: [["前", first, "中", second, "后"]] }, ctx, options);

    expect(order).toEqual(["开始一", "完成一", "开始二", "完成二"]);
    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith(["前", "一", "!", "中", "二", "!", "后"]);
  });

  test("解析失败时记录错误并回退原文，其他片段照常发送", async () => {
    const ctx = createContext("weixin");
    const options = createOptions();
    options.capabilities.register({
      name: "broken",
      async resolve() {
        throw new Error("无法解析");
      },
    });
    options.capabilities.register({ name: "healthy", resolve: async () => ["正常"] });
    const broken: CapabilityPart = { type: "capability", name: "broken", raw: "[失败]", data: null };
    const healthy: CapabilityPart = { ...broken, name: "healthy", raw: "[健康]" };

    await expect(deliverReply({ groups: [[broken, healthy], ["下一条"]] }, ctx, options)).resolves.toBeUndefined();

    expect(options.logger.error).toHaveBeenCalledExactlyOnceWith("解析能力片段失败", {
      event: "capability.resolve.failed",
      capability: "broken",
      reason: "Error: 无法解析",
    });
    expect(ctx.reply.mock.calls.map(([parts]) => parts)).toEqual([["[失败]", "正常"], ["下一条"]]);
  });

  test("解析结果为空的组不发送", async () => {
    const ctx = createContext("weixin");
    const options = createOptions();
    options.capabilities.register({ name: "hidden", resolve: async () => [] });

    await deliverReply({ groups: [[{ type: "capability", name: "hidden", raw: "[隐藏]", data: null }]] }, ctx, options);

    expect(ctx.reply).not.toHaveBeenCalled();
  });

  test("先解析能力片段，再把渠道原语交给提及解析", async () => {
    const ctx = createContext("onebot", "group");
    const options = createOptions();
    options.capabilities.register({ name: "alias", resolve: async () => ["@用户"] });
    const mention = { type: "at", userId: "42", raw: "@用户" } as const;
    const resolveMentions = vi.fn(() => [[mention]]);

    await deliverReply({ groups: [[{ type: "capability", name: "alias", raw: "[用户]", data: null }]] }, ctx, {
      ...options,
      resolveMentions,
    });

    expect(resolveMentions).toHaveBeenCalledExactlyOnceWith([["@用户"]]);
    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith([mention]);
  });

  test("提供提及解析时，群聊 @昵称 在交给渠道前解析为行内段", async () => {
    const ctx = createContext("onebot", "group");
    const image = { type: "image", href: "image.png", alt: "图", raw: "![图](image.png)" } as const;
    const groups = [["请问@用户 你好", image, " 辛苦了"], ["@机器人 @陌生人"]];
    const resolveMentions = vi.fn((next: ChannelPart[][]) =>
      next.map((parts) =>
        parts.flatMap((part): ChannelPart[] => {
          if (typeof part !== "string" || !part.includes("@用户")) return [part];
          const [before = "", after = ""] = part.split("@用户 ");
          return [before, { type: "at", userId: "123456789", raw: "@用户" }, after];
        }),
      ),
    );
    await deliverReply({ groups }, ctx, { ...createOptions(), resolveMentions });

    expect(resolveMentions).toHaveBeenCalledExactlyOnceWith(groups);
    expect(ctx.reply.mock.calls.map(([parts]) => parts)).toEqual([
      ["请问", { type: "at", userId: "123456789", raw: "@用户" }, "你好", image, " 辛苦了"],
      ["@机器人 @陌生人"],
    ]);
  });

  test.each([
    ["onebot", "group"],
    ["qqbot", "group"],
    ["weixin", "private"],
  ] as const)("%s/%s 未提供提及解析时文本原样发送", async (platform, conversationType) => {
    const ctx = createContext(platform, conversationType);
    await deliverReply({ groups: [["@用户 你好"]] }, ctx, createOptions());

    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith(["@用户 你好"]);
  });

  test("组间按 delayMs 间隔发送", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createContext("qqbot");
      const delivered = deliverReply({ groups: [["一"], ["二"], ["三"]] }, ctx, { ...createOptions(), delayMs: 500 });
      await vi.advanceTimersByTimeAsync(0);
      expect(ctx.reply).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(ctx.reply).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(500);
      expect(ctx.reply).toHaveBeenCalledTimes(3);
      // 最后一组发送后仍等待一个间隔，保持与原实现一致的节奏。
      await vi.advanceTimersByTimeAsync(500);
      await expect(delivered).resolves.toBeUndefined();
      expect(ctx.reply).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
