import { expect, test } from "vitest";
import { accountId, generateChatGPTImage } from "../src/chatgpt.ts";
import { applyConfigInput, configDefaults, configInputSchema, configSchema, snapshotOf } from "../src/config.ts";

const token =
  "eyJhbGciOiJSUzI1NiJ9." +
  Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-123" } })).toString(
    "base64url",
  ) +
  ".sig";

function sseBody(events: object[]): string {
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
}

function sseResponse(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

test("从 JWT 中读取账号 ID", () => {
  expect(accountId(token)).toBe("acct-123");
  expect(() => accountId("not-a-jwt")).toThrow("缺少账号 ID");
});

test("解析 SSE 响应中的图片与文本", async () => {
  const png = Buffer.from("89504e47", "hex").toString("base64");
  const events = [
    { type: "response.output_text.delta", delta: "已生成" },
    {
      type: "response.output_item.done",
      item: { type: "image_generation_call", result: png },
    },
    { type: "response.output_item.done", item: { type: "message", content: [{ type: "output_text", text: " 完成" }] } },
  ];
  const fetchMock = async () => sseResponse(sseBody(events));
  const result = await generateChatGPTImage({ prompt: "一只猫", token, fetchImpl: fetchMock });
  expect(result.images).toHaveLength(1);
  expect(result.images[0]).toEqual(Buffer.from("89504e47", "hex"));
  // message 完成事件会覆盖同 key 的增量文本，最终文本以完整消息为准。
  expect(result.text).toBe("完成");
});

test("错误事件与 HTTP 失败会抛出可读错误", async () => {
  await expect(
    generateChatGPTImage({
      prompt: "p",
      token,
      fetchImpl: async () => sseResponse(sseBody([{ type: "error", error: { message: "额度不足" } }])),
    }),
  ).rejects.toThrow("ChatGPT 生图失败：额度不足");
  await expect(
    generateChatGPTImage({ prompt: "p", token, fetchImpl: async () => new Response("denied", { status: 401 }) }),
  ).rejects.toThrow("HTTP 401");
});

test("配置输入保留原值或清除，快照不含明文", () => {
  const parsed = configInputSchema.parse({ token: "  abc  " });
  expect(applyConfigInput(configDefaults, parsed)).toEqual({ token: "abc" });
  // 留空表示保持原值，null 表示清除。
  expect(applyConfigInput({ token: "abc" }, {})).toEqual({ token: "abc" });
  expect(applyConfigInput({ token: "abc" }, { token: null })).toEqual({ token: "" });
  const config = configSchema.parse({ token: "abc" });
  expect(snapshotOf(config)).toEqual({ token_configured: true });
  expect(JSON.stringify(snapshotOf(config))).not.toContain("abc");
});
