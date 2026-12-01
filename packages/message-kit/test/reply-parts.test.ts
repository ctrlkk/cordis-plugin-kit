import { expect, test, vi } from "vitest";
import { replyWithSeparateMedia } from "../src/reply-parts.ts";

test("合并相邻文本，媒体按原顺序单独发送，@ 片段退化为原文", async () => {
  const image = { type: "image", href: "image.png", alt: "", raw: "![](image.png)" } as const;
  const file = { type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" } as const;
  const sticker = { type: "sticker", href: "C:/stickers/贴纸.png", raw: "[贴纸]", alt: "贴纸" } as const;
  const sendPart = vi.fn(async (part: unknown) => part);

  const result = await replyWithSeparateMedia(
    [" 你好 ", { type: "at", userId: "1", raw: "@机器人" }, image, " ", sticker, "再见", file],
    sendPart,
  );

  expect(sendPart.mock.calls.map(([part]) => part)).toEqual(["你好 @机器人", image, sticker, "再见", file]);
  expect(result).toBe(file);
});

test("没有媒体时整段文本只发送一次", async () => {
  const sendPart = vi.fn(async (part: unknown) => part);
  const result = await replyWithSeparateMedia(["第一段", " 第二段"], sendPart);
  expect(sendPart).toHaveBeenCalledExactlyOnceWith("第一段 第二段");
  expect(result).toBe("第一段 第二段");
});

test("空片段不发送任何内容", async () => {
  const sendPart = vi.fn(async (part: unknown) => part);
  expect(await replyWithSeparateMedia(["  "], sendPart)).toBeUndefined();
  expect(sendPart).not.toHaveBeenCalled();
});
