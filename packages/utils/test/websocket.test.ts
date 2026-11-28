import { messageDataToString } from "utils/websocket";
import { expect, test } from "vitest";

test("将 WebSocket 文本、ArrayBuffer 和 Blob 转成文本，保留其他值的转换方式", async () => {
  const text = "消息";
  await expect(messageDataToString(text)).resolves.toBe(text);
  await expect(messageDataToString(new TextEncoder().encode(text).buffer)).resolves.toBe(text);
  await expect(messageDataToString(new Blob([text]))).resolves.toBe(text);
  await expect(messageDataToString(42)).resolves.toBe("42");
});
