import type { AgentInput } from "message-contract";
import { dayjs } from "message-kit";
import { expect, test } from "vitest";
import { renderPiInput } from "../src/pi-input.ts";

test("保留消息结构、媒体占位和引用身份，并转义属性", () => {
  const result = renderPiInput(
    {
      messages: [
        {
          sender: { id: 'u&"', nickname: "用户<一>" },
          time: dayjs("2026-11-29T09:05:00").toDate(),
          content: [
            { type: "text", text: "看看" },
            { type: "mention", userId: "u2", nickname: "小明" },
            { type: "image", path: "cache/test.png" },
            { type: "audio" },
            {
              type: "reply",
              sender: { nickname: '原&"作者' },
              content: [{ type: "reply", content: [{ type: "text", text: "引用内容" }] }],
            },
            { type: "card", json: '{"title":"卡片"}' },
          ],
        },
      ],
    },
    dayjs("2026-11-29T12:00:00"),
  );
  expect(result).toContain('user_id="u&amp;&quot;"');
  expect(result).toContain('nickname="用户&lt;一&gt;"');
  expect(result).toContain('date="上午 09:05"');
  expect(result).toContain(
    '看看@小明`cache/test.png`[音频]\n<reply nickname="原&amp;&quot;作者"><reply>引用内容</reply></reply>\n<card>\n{"title":"卡片"}\n</card>',
  );
});

test("按顺序分隔批次消息，忽略空引用，跨日显示日期", () => {
  const result = renderPiInput(
    {
      messages: [
        {
          sender: { id: "1", nickname: "甲" },
          time: dayjs("2026-11-28T21:30:00").toDate(),
          content: [
            { type: "reply", content: [] },
            { type: "text", text: "第一条" },
          ],
        },
        {
          sender: { id: "2", nickname: "乙" },
          time: dayjs("2026-11-29T15:30:00").toDate(),
          content: [{ type: "video" }],
        },
      ],
    },
    dayjs("2026-11-29T12:00:00"),
  );
  expect(result).toContain('date="11-28 晚上 09:30"');
  expect(result).toContain("第一条\n</user_input>\n\n<user_input");
  expect(result).toContain('date="下午 03:30"');
  expect(result).toContain("[视频]");
  expect(result).not.toContain("<reply>");
});

test("没有消息时输出为空", () => {
  expect(renderPiInput({ messages: [] })).toBe("");
});
