import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  downloadMedia,
  getUpdates,
  loginWithQr,
  MessageItemType,
  sendFile,
  sendImage,
  sendText,
  WeixinClient,
} from "weixin";

const credentials = { accountId: "bot", token: "test-token" };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("发送文本包含 Bearer 凭证、上下文和协议消息段", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe("https://ilinkai.weixin.qq.com/ilink/bot/sendmessage");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-token");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      msg: {
        to_user_id: "user",
        context_token: "context",
        message_type: 2,
        item_list: [{ type: MessageItemType.TEXT, text_item: { text: "hello" } }],
      },
    });
    return Response.json({ ret: 0 });
  });
  await sendText(credentials, "user", "context", "hello");
  expect(fetch).toHaveBeenCalledOnce();
});

test("发送业务错误和 HTTP 错误不会当作成功", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ret: 1, errmsg: "denied" }));
  await expect(sendText(credentials, "user", undefined, "hello")).rejects.toThrow("denied");
  fetch.mockResolvedValue(new Response("denied", { status: 403 }));
  await expect(sendText(credentials, "user", undefined, "hello")).rejects.toThrow(/403/);
});

test("长轮询本地超时返回空更新，外部取消则抛出异常", async () => {
  vi.useFakeTimers();
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  });
  const waiting = getUpdates(credentials, "cursor", 50);
  await vi.advanceTimersByTimeAsync(50);
  await expect(waiting).resolves.toEqual({ ret: 0, msgs: [], get_updates_buf: "cursor" });
  const before = fetch.mock.calls.length;
  await expect(getUpdates(credentials, "cursor", 50, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(before);
});

test.each(["raw", "hex"] as const)("下载媒体支持 %s 编码的 AES key", async (encoding) => {
  const key = Buffer.from("0123456789abcdef");
  const plain = Buffer.from("image data");
  const cipher = createCipheriv("aes-128-ecb", key, null);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(encrypted));
  const aesKey = (encoding === "raw" ? key : Buffer.from(key.toString("hex"))).toString("base64");
  await expect(
    downloadMedia({ image_item: { media: { full_url: "https://cdn.invalid/image", aes_key: aesKey } } }),
  ).resolves.toEqual(plain);
});

test("缺少媒体返回 null，无效密钥直接拒绝而不下载", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  await expect(downloadMedia({ type: MessageItemType.TEXT })).resolves.toBeNull();
  await expect(
    downloadMedia({ image_item: { media: { aes_key: "bad", full_url: "https://cdn.invalid" } } }),
  ).rejects.toThrow(/AES key/);
  expect(fetch).not.toHaveBeenCalled();
});

test("图片发送先申请上传地址，再加密上传，最后发送图片消息", async () => {
  const plain = Buffer.from("test image");
  let key = Buffer.alloc(0);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const target = String(input);
    if (target.endsWith("getuploadurl")) {
      const request = JSON.parse(String(init?.body));
      key = Buffer.from(request.aeskey, "hex");
      expect(request.rawsize).toBe(plain.length);
      return Response.json({ upload_full_url: "https://cdn.invalid/upload" });
    }
    if (target === "https://cdn.invalid/upload") {
      const decipher = createDecipheriv("aes-128-ecb", key, null);
      expect(Buffer.concat([decipher.update(init?.body as Uint8Array), decipher.final()])).toEqual(plain);
      return new Response(null, { headers: { "x-encrypted-param": "download-param" } });
    }
    expect(JSON.parse(String(init?.body)).msg.item_list[0]).toMatchObject({
      type: MessageItemType.IMAGE,
      image_item: {
        media: {
          encrypt_query_param: "download-param",
          aes_key: Buffer.from(key.toString("hex")).toString("base64"),
        },
      },
    });
    return Response.json({ ret: 0 });
  });
  await sendImage(credentials, "user", "context", plain);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("文件发送使用 iLink 文件媒体协议并加密上传 Buffer", async () => {
  const plain = Buffer.from("test file payload");
  let key = Buffer.alloc(0);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const target = String(input);
    if (target.endsWith("getuploadurl")) {
      const request = JSON.parse(String(init?.body));
      key = Buffer.from(request.aeskey, "hex");
      expect(request).toMatchObject({
        media_type: 3,
        to_user_id: "user",
        rawsize: plain.length,
        rawfilemd5: createHash("md5").update(plain).digest("hex"),
        filesize: Math.ceil((plain.length + 1) / 16) * 16,
        no_need_thumb: true,
      });
      return Response.json({ upload_full_url: "https://cdn.invalid/file-upload" });
    }
    if (target === "https://cdn.invalid/file-upload") {
      const decipher = createDecipheriv("aes-128-ecb", key, null);
      expect(Buffer.concat([decipher.update(init?.body as Uint8Array), decipher.final()])).toEqual(plain);
      return new Response(null, { headers: { "x-encrypted-param": "file-download-param" } });
    }

    const message = JSON.parse(String(init?.body)).msg;
    expect(message.to_user_id).toBe("user");
    expect(message.context_token).toBe("context");
    expect(message.item_list[0]).toMatchObject({
      type: MessageItemType.FILE,
      file_item: {
        media: {
          encrypt_query_param: "file-download-param",
          aes_key: Buffer.from(key.toString("hex"), "ascii").toString("base64"),
          encrypt_type: 1,
        },
        file_name: "report.txt",
        len: String(plain.length),
      },
    });
    return Response.json({ ret: 0 });
  });

  await sendFile(credentials, "user", "context", plain, "report.txt");
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("WeixinClient.sendFile 读取本地文件并沿用入站 sender 和 context_token", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fatfish-weixin-"));
  const filePath = join(directory, "local.txt");
  const plain = Buffer.from("local file");
  const client = new WeixinClient(credentials, { load: async () => "", save: async () => {} });
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const target = String(input);
    if (target.endsWith("getuploadurl")) {
      expect(JSON.parse(String(init?.body))).toMatchObject({ media_type: 3, to_user_id: "sender" });
      return Response.json({ upload_full_url: "https://cdn.invalid/file-upload" });
    }
    if (target === "https://cdn.invalid/file-upload") {
      return new Response(null, { headers: { "x-encrypted-param": "file-download-param" } });
    }
    const message = JSON.parse(String(init?.body)).msg;
    expect(message).toMatchObject({
      to_user_id: "sender",
      context_token: "inbound-context",
      item_list: [{ type: MessageItemType.FILE, file_item: { file_name: "报告.txt", len: String(plain.length) } }],
    });
    return Response.json({ ret: 0 });
  });

  try {
    await writeFile(filePath, plain);
    await client.sendFile({ from_user_id: " sender ", context_token: "inbound-context" }, filePath, "报告.txt");
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("文件发送的 AbortSignal 会取消 CDN 上传", async () => {
  const controller = new AbortController();
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).endsWith("getuploadurl")) {
      return Response.json({ upload_full_url: "https://cdn.invalid/file-upload" });
    }
    expect(String(input)).toBe("https://cdn.invalid/file-upload");
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
    throw new DOMException("aborted", "AbortError");
  });

  await expect(
    sendFile(credentials, "user", undefined, Buffer.from("file"), "file.txt", controller.signal),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("客户端可按目标用户主动发送文本和图片，不依赖入站上下文", async () => {
  const plain = Buffer.from("主动发送图片");
  const client = new WeixinClient(credentials, {
    load: async () => "",
    save: async () => {},
  });
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const target = String(input);
    if (target === "https://cdn.invalid/image") return new Response(plain);
    if (target.endsWith("getuploadurl")) {
      expect(JSON.parse(String(init?.body))).toMatchObject({ to_user_id: "target-user" });
      return Response.json({ upload_full_url: "https://cdn.invalid/upload" });
    }
    if (target === "https://cdn.invalid/upload") {
      return new Response(null, { headers: { "x-encrypted-param": "download-param" } });
    }
    if (target.endsWith("sendmessage")) {
      const message = JSON.parse(String(init?.body)).msg;
      expect(message.to_user_id).toBe("target-user");
      expect(message).not.toHaveProperty("context_token");
      if (message.item_list[0].type === MessageItemType.TEXT) {
        expect(message.item_list[0].text_item.text).toBe("hello");
      } else {
        expect(message.item_list[0].type).toBe(MessageItemType.IMAGE);
      }
      return Response.json({ ret: 0 });
    }
    throw new Error(`意外的请求：${target}`);
  });

  await client.sendTo(" target-user ", "hello");
  await client.sendTo("target-user", { type: "image", url: "https://cdn.invalid/image" });

  expect(fetch).toHaveBeenCalledTimes(5);
});

test("微信扫码登录通过回调展示二维码，成功后返回凭证", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).includes("get_bot_qrcode")) {
      expect(JSON.parse(String(init?.body))).toEqual({ local_token_list: ["local"] });
      return Response.json({ qrcode: "qr", qrcode_img_content: "qr-content" });
    }
    return Response.json({ status: "confirmed", bot_token: "token", ilink_bot_id: "account" });
  });
  const events = { onQrCode: vi.fn(), onScanned: vi.fn(), onVerifyCodeRequired: vi.fn(), waitForVerifyCode: vi.fn() };
  await expect(loginWithQr(events, "local")).resolves.toEqual({ accountId: "account", token: "token" });
  expect(events.onQrCode).toHaveBeenCalledWith("qr-content");
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("微信确认登录缺少凭证时拒绝", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
    Response.json(
      String(input).includes("get_bot_qrcode")
        ? { qrcode: "qr", qrcode_img_content: "content" }
        : { status: "confirmed" },
    ),
  );
  await expect(
    loginWithQr({ onQrCode: vi.fn(), onScanned: vi.fn(), onVerifyCodeRequired: vi.fn(), waitForVerifyCode: vi.fn() }),
  ).rejects.toThrow(/完整凭证/);
});

test("客户端保存同步游标，过滤自身和发出消息，解析文本、语音及引用", async () => {
  const store = { load: vi.fn(async () => "old"), save: vi.fn(async (_value: string) => {}) };
  let client: WeixinClient;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (!String(input).endsWith("getupdates")) return Response.json({ ret: 0 });
    expect(JSON.parse(String(init?.body)).get_updates_buf).toBe("old");
    return Response.json({
      ret: 0,
      get_updates_buf: "next",
      msgs: [
        { from_user_id: "bot", item_list: [{ type: 1, text_item: { text: "self" } }] },
        { from_user_id: "user", message_type: 2, item_list: [{ type: 1, text_item: { text: "sent" } }] },
        {
          from_user_id: "user",
          item_list: [
            {
              type: 1,
              text_item: { text: "hello" },
              ref_msg: { title: "quoted", message_item: { type: 1, text_item: { text: "before" } } },
            },
            { type: 3, voice_item: { text: "voice" } },
          ],
        },
      ],
    });
  });
  client = new WeixinClient(credentials, store);
  const handler = vi.fn(async () => {
    await client.stop();
  });
  await client.start(handler);
  expect(handler).toHaveBeenCalledOnce();
  expect(handler.mock.calls[0]).toEqual([
    expect.objectContaining({
      segments: [
        { type: "reply", data: { title: "quoted", segments: [{ type: "text", text: "before" }] } },
        { type: "text", text: "hello" },
        { type: "text", text: "[语音转文字] voice" },
      ],
    }),
  ]);
  expect(store.save).toHaveBeenCalledWith("next");
});
