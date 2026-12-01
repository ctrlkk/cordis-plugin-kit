import { afterEach, describe, expect, test, vi } from "vitest";
import { parseMarkdown, type ReplyRule } from "../src/markdown.ts";

afterEach(() => vi.unstubAllGlobals());

const stickerRule: ReplyRule = {
  name: "sticker",
  syntax: {
    pattern: /^\[([\p{L}][\p{L}\p{N}_-]+)\](?![([])/u,
    start: (src) => src.indexOf("["),
    toData: (match) => ({ name: match[1]! }),
  },
};

describe("parseMarkdown", () => {
  test("按顺序解析文字、图片、视频和贴纸，连续文本合并", () => {
    expect(parseMarkdown("你好 **呀** ![图片](image.png) ![视频](clip.mp4)  [开心] 再见", [stickerRule])).toEqual([
      [
        "你好 呀 ",
        { type: "image", href: "image.png", alt: "图片", raw: "![图片](image.png)" },
        " ",
        { type: "video", href: "clip.mp4", raw: "![视频](clip.mp4)" },
        "  ",
        { type: "capability", name: "sticker", raw: "[开心]", data: { name: "开心" } },
        " 再见",
      ],
    ]);
  });

  test("图文只在同一段落内合并，保留换行和空行边界", () => {
    expect(parseMarkdown("概览\n\n开场\n\n看图：\n![图](image.png)\n下方说明\n\n下一段")).toEqual([
      ["概览\n\n开场"],
      ["看图：\n", { type: "image", href: "image.png", alt: "图", raw: "![图](image.png)" }, "\n下方说明"],
      ["下一段"],
    ]);
  });

  test.each(["cache/missing.MP4", "C:/missing/video.mov", "https://example.com/video.webm?token=1#t=10"])(
    "保留视频引用，不要求文件存在或可下载：%s",
    (href) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const raw = `![视频](${href})`;
      expect(parseMarkdown(raw)).toEqual([[{ type: "video", href, raw }]]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  test("保留原始图片语法，下载延迟到发送", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const raw = '![照片](https://example.com/image.jpg "标题")';
    expect(parseMarkdown(raw)).toEqual([[{ type: "image", href: "https://example.com/image.jpg", alt: "照片", raw }]]);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("普通链接和代码中的媒体语法不生成视频或贴纸段", () => {
    const raw = "[视频](clip.mp4) [1] [x] `![视频](clip.mp4)`";
    expect(parseMarkdown(raw, [stickerRule])).toEqual([[raw]]);
    const code = "`[开心]`\n\n```\n[开心]\n```";
    expect(parseMarkdown(code, [stickerRule])).toEqual([[code]]);
  });

  test("未提供能力规则时保留文本", () => {
    expect(parseMarkdown("[开心]")).toEqual([["[开心]"]]);
  });

  test("按字典序倒序传入规则时，字典序靠前的能力优先匹配", () => {
    expect(
      parseMarkdown("[开心]", [
        { ...stickerRule, name: "z" },
        { ...stickerRule, name: "a" },
      ]),
    ).toEqual([[{ type: "capability", name: "a", raw: "[开心]", data: { name: "开心" } }]]);
  });

  test("规则放弃时保留原文，也允许其他规则匹配", () => {
    const declined = { name: "declined", syntax: { ...stickerRule.syntax, toData: () => undefined } };
    expect(parseMarkdown("[开心]", [declined])).toEqual([["[开心]"]]);
    expect(parseMarkdown("[开心]", [stickerRule, declined])).toEqual([
      [{ type: "capability", name: "sticker", raw: "[开心]", data: { name: "开心" } }],
    ]);
  });

  test.each(["image", "text"])("能力名为 %s 时，不影响 Markdown 内置标记与相邻文本", (name) => {
    expect(parseMarkdown("![图](image.png) [开心] 再见", [{ ...stickerRule, name }])).toEqual([
      [
        { type: "image", href: "image.png", alt: "图", raw: "![图](image.png)" },
        " ",
        { type: "capability", name, raw: "[开心]", data: { name: "开心" } },
        " 再见",
      ],
    ]);
  });
});
