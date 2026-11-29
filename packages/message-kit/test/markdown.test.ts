import { afterEach, describe, expect, test, vi } from "vitest";
import { parseMarkdown } from "../src/markdown.ts";

afterEach(() => vi.unstubAllGlobals());

describe("parseMarkdown", () => {
  test("按顺序解析文字、图片、视频和贴纸，连续文本合并", () => {
    expect(parseMarkdown("你好 **呀** ![图片](image.png) ![视频](clip.mp4)  [开心] 再见")).toEqual([
      [
        "你好 呀 ",
        { type: "image", href: "image.png", alt: "图片", raw: "![图片](image.png)" },
        " ",
        { type: "video", href: "clip.mp4", raw: "![视频](clip.mp4)" },
        "  ",
        { type: "sticker", name: "开心", raw: "[开心]" },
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
    expect(parseMarkdown(raw)).toEqual([[raw]]);
  });
});
