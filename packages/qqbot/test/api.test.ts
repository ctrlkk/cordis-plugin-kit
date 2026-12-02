import { expect, test, vi } from "vitest";
import { QQBotHttpClient } from "../src/index.ts";

test("图片分片上传超时报告请求阶段，不暴露预签名 URL", async () => {
  const xhr = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/app/getAppAccessToken") return Response.json({ access_token: "token" });
    if (url.pathname.endsWith("/upload_prepare")) {
      return Response.json({
        upload_id: "upload",
        block_size: "3",
        parts: [{ index: 0, presigned_url: "https://upload.example/part?secret=token" }],
      });
    }
    if (url.hostname !== "upload.example") throw new Error("请求应在分片上传阶段停止");
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener(
        "abort",
        () => reject(new DOMException("This operation was aborted", "AbortError")),
        { once: true },
      );
    });
  });
  const client = new QQBotHttpClient({ appId: "app", appSecret: "secret" }, { fetch: xhr, requestTimeoutMs: 10 });

  await expect(
    client.sendImage({ scope: "c2c", targetId: "user" }, "data:image/png;base64,AQID"),
  ).rejects.toMatchObject({ message: "QQ Bot 请求超时：PUT 文件分片（10ms）" });
  expect(xhr).toHaveBeenCalledTimes(3);
});
