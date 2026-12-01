import { expect, test } from "vitest";
import { composeReply } from "../src/compose-reply.ts";
import type { ReplyRule } from "../src/markdown.ts";
import { cleanMessage } from "../src/splitter.ts";

const settings = {
  removeBracketedNarration: true,
  splitter: { enable: true, maxLength: 512, maxSentenceNum: 10, maxSplitNum: 3 },
};

const stickerRules: ReplyRule[] = [
  {
    name: "sticker",
    syntax: {
      pattern: /^\[([\p{L}][\p{L}\p{N}_-]+)\](?![([])/u,
      start: (src) => src.indexOf("["),
      toData: (match) => ({ name: match[1]! }),
    },
  },
];

test("纯文本按句拆分，图文组保持在一起", () => {
  expect(
    composeReply(
      "第一句。第二句。\n\n看图：\n![图](missing.png) [开心] 说明。\n\n![视频](missing.mp4)",
      settings,
      stickerRules,
    ),
  ).toEqual({
    groups: [
      ["第一句"],
      ["第二句"],
      [
        "看图：\n",
        { type: "image", href: "missing.png", alt: "图", raw: "![图](missing.png)" },
        " ",
        { type: "capability", name: "sticker", raw: "[开心]", data: { name: "开心" } },
        " 说明。",
      ],
      [{ type: "video", href: "missing.mp4", raw: "![视频](missing.mp4)" }],
    ],
  });
});

test("先分词再清理旁白，纯贴纸回复不会被当作旁白移除", () => {
  expect(cleanMessage("[晚安]")).toBe("呃呃");
  expect(composeReply("[晚安]", settings, stickerRules)).toEqual({
    groups: [[{ type: "capability", name: "sticker", raw: "[晚安]", data: { name: "晚安" } }]],
  });
});

test("按设置移除旁白，关闭后保留原文", () => {
  expect(composeReply("（轻声）你好。", settings)).toEqual({ groups: [["你好"]] });
  expect(composeReply("（轻声）你好。", { ...settings, removeBracketedNarration: false })).toEqual({
    groups: [["（轻声）你好"]],
  });
  expect(composeReply("（轻声）你好。", { ...settings, splitter: { ...settings.splitter, enable: false } })).toEqual({
    groups: [["你好。"]],
  });
});
