import type { ChannelReplyContext, MessagePart, ReplyOutput } from "message-contract";
import { describe, expect, test, vi } from "vitest";
import { deliverReply } from "../src/reply-delivery.ts";

function createContext(
  platform: ChannelReplyContext["platform"],
  conversationType: ChannelReplyContext["conversationType"] = "private",
) {
  return {
    platform,
    conversationType,
    selfId: "bot",
    reply: vi.fn(async (_parts: readonly MessagePart[]) => undefined),
    sendFile: vi.fn(async (_path: string, _name: string) => undefined),
    setTyping: vi.fn(async () => () => undefined),
  } satisfies ChannelReplyContext;
}

describe("deliverReply", () => {
  test("按序发送文字、媒体引用和显式附件，并单独发送表情包", async () => {
    const ctx = createContext("weixin");
    const output: ReplyOutput = {
      groups: [
        ["你好", { type: "sticker", name: "贴纸", raw: "[贴纸]" }],
        [{ type: "image", href: "image.png", alt: "", raw: "![](image.png)" }],
        [{ type: "video", href: "video.mp4", raw: "![](video.mp4)" }],
        [{ type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" }],
        ["再见"],
      ],
    };

    await deliverReply(output, ctx, { delayMs: 0 });
    expect(ctx.reply.mock.calls.map(([parts]) => parts)).toEqual([
      ["你好"],
      [{ type: "sticker", name: "贴纸", raw: "[贴纸]" }],
      [{ type: "image", href: "image.png", alt: "", raw: "![](image.png)" }],
      [{ type: "video", href: "video.mp4", raw: "![](video.mp4)" }],
      [{ type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" }],
      ["再见"],
    ]);
    expect(ctx.sendFile).not.toHaveBeenCalled();
  });

  test("提供提及解析时，群聊 @昵称 在交给渠道前解析为行内段", async () => {
    const ctx = createContext("onebot", "group");
    const image = { type: "image", href: "image.png", alt: "图", raw: "![图](image.png)" } as const;
    const groups = [["请问@用户 你好", image, " 辛苦了"], ["@机器人 @陌生人"]];
    const resolveMentions = vi.fn((next: MessagePart[][]) =>
      next.map((parts) =>
        parts.flatMap((part): MessagePart[] => {
          if (typeof part !== "string" || !part.includes("@用户")) return [part];
          const [before = "", after = ""] = part.split("@用户 ");
          return [before, { type: "at", userId: "123456789", raw: "@用户" }, after];
        }),
      ),
    );
    await deliverReply({ groups }, ctx, { delayMs: 0, resolveMentions });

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
    await deliverReply({ groups: [["@用户 你好"]] }, ctx, { delayMs: 0 });

    expect(ctx.reply).toHaveBeenCalledExactlyOnceWith(["@用户 你好"]);
  });

  test("组间按 delayMs 间隔发送", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createContext("qqbot");
      const delivered = deliverReply({ groups: [["一"], ["二"], ["三"]] }, ctx, { delayMs: 500 });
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
