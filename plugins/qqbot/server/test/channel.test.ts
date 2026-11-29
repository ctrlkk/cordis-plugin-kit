import { createCipheriv, randomBytes } from "node:crypto";
import type { Logger } from "@deepseek-ai/cordis";
import type { ChannelReplyContext, PendingMessage } from "message-contract";
import type { ReplyMedia } from "message-kit";
import { QQBotClient } from "qqbot";
import { afterEach, expect, test, vi } from "vitest";
import type { QQBotRuntime } from "../../shared/status.ts";
import { createQQBotChannel } from "../src/channel.ts";
import { defaults, type QQBotConfig } from "../src/config.ts";

class FakeGateway extends EventTarget {
  static current: FakeGateway;
  readyState = 1;

  constructor() {
    super();
    FakeGateway.current = this;
    queueMicrotask(() => this.emit({ op: 10, d: { heartbeat_interval: 30_000 } }));
  }

  send(data: string) {
    if (JSON.parse(data).op === 2) this.emit({ op: 0, t: "READY", s: 1, d: { session_id: "gateway-session" } });
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }

  emit(payload: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }

  group(
    id: string,
    content = id,
    event: "GROUP_MESSAGE_CREATE" | "GROUP_AT_MESSAGE_CREATE" = "GROUP_AT_MESSAGE_CREATE",
  ) {
    this.emit({
      op: 0,
      t: event,
      d: {
        id,
        group_openid: "group",
        author: { member_openid: "member", username: "成员" },
        content,
        timestamp: "2026-11-28T12:00:00.000Z",
      },
    });
  }

  private(id: string, content = id) {
    this.emit({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { id, author: { user_openid: "user", username: "用户" }, content, timestamp: "2026-11-28T12:00:00.000Z" },
    });
  }
}

function bindingResult(key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const encrypted = Buffer.concat([iv, cipher.update("scanned-secret"), cipher.final(), cipher.getAuthTag()]);
  return Response.json({
    retcode: 0,
    data: { status: 2, bot_appid: "scanned-app", bot_encrypt_secret: encrypted.toString("base64") },
  });
}

function createHarness(initial: Partial<QQBotConfig> = {}, withDispatch = true) {
  const config: QQBotConfig = { ...defaults, enabled: true, app_id: "app", app_secret: "secret", ...initial };
  const states: QQBotRuntime[] = [];
  const saved: { appId: string; appSecret: string }[] = [];
  const enqueued: { sessionId: string; message: PendingMessage; ctx: ChannelReplyContext }[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const replyMedia: ReplyMedia = { openMedia: vi.fn(async () => undefined), readDataUrl: vi.fn(async () => undefined) };
  const poll = Promise.withResolvers<Response>();
  let bindKey = "";
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/create_bind_task")) {
      bindKey = JSON.parse(String(init?.body)).key;
      return Response.json({ retcode: 0, data: { task_id: "bind-task" } });
    }
    if (path.endsWith("/poll_bind_result")) {
      // 与真实 fetch 一致：取消时立即以中止原因拒绝。
      return new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => reject(signal!.reason);
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        void poll.promise.then(resolve, reject);
      });
    }
    if (path === "/app/getAppAccessToken") return Response.json({ access_token: "test-token" });
    if (path === "/gateway") return Response.json({ url: "wss://gateway.invalid/" });
    throw new Error(`Unexpected QQ API: ${path}`);
  });
  const channel = createQQBotChannel({
    getConfig: () => config,
    saveCredentials(credentials) {
      saved.push({ appId: credentials.appId, appSecret: credentials.appSecret });
      Object.assign(config, { app_id: credentials.appId, app_secret: credentials.appSecret });
    },
    onStatus: (next) => states.push(next),
    getDispatch: () =>
      withDispatch
        ? {
            getBot(sessionId) {
              return {
                enqueue(message, ctx) {
                  enqueued.push({ sessionId, message, ctx });
                },
              };
            },
            replyMedia,
            get agentName() {
              return null;
            },
          }
        : undefined,
    logger,
    clientOptions: { fetch, webSocketFactory: () => new FakeGateway() },
  });
  return {
    channel,
    states,
    saved,
    enqueued,
    logger,
    replyMedia,
    config,
    poll,
    bindKey: () => bindKey,
  };
}

afterEach(() => vi.restoreAllMocks());

test("使用已配置的凭证连接 Gateway，停用后断开", async () => {
  const harness = createHarness();
  await harness.channel.start();
  expect(harness.states).toEqual([
    { status: "connecting" },
    { status: "ready", qrcode_content: undefined, error: undefined },
  ]);
  expect(harness.saved).toEqual([]);

  harness.channel.stop();
  expect(FakeGateway.current.readyState).toBe(3);
});

test("入站消息转交给调度器，回复按片段分别发送", async () => {
  const harness = createHarness();
  const reply = vi.spyOn(QQBotClient.prototype, "reply").mockResolvedValue({ id: "reply" });
  const sendFile = vi.spyOn(QQBotClient.prototype, "sendFile").mockResolvedValue({ id: "file" });
  await harness.channel.start();

  FakeGateway.current.group("你好", "  @机器人 你好 ");
  await vi.waitFor(() => expect(harness.enqueued).toHaveLength(1));
  const first = harness.enqueued[0]!;
  const { sessionId, message, ctx } = first;
  expect(sessionId).toBe("qqbot:group:group");
  expect(message).toEqual({
    userId: "member",
    nickname: "成员",
    date: new Date("2026-11-28T12:00:00.000Z"),
    isAt: true,
    unifiedMessages: [{ type: "text", text: "  @机器人 你好 " }],
  });
  expect(ctx).toMatchObject({ platform: "qqbot", conversationType: "group", selfId: "app" });

  await ctx.reply([
    "第一段",
    { type: "file", raw: "报告", filePath: "C:/cache/report.pdf", fileName: "report.pdf" },
    "第二段",
  ]);
  expect(reply.mock.calls.map(([inbound, text]) => [inbound.messageId, text])).toEqual([
    ["你好", "第一段"],
    ["你好", "第二段"],
  ]);
  expect(sendFile).toHaveBeenCalledExactlyOnceWith(
    { scope: "group", targetId: "group", msgId: "你好" },
    "C:/cache/report.pdf",
    "report.pdf",
  );
  expect(harness.replyMedia.openMedia).not.toHaveBeenCalled();
  harness.channel.stop();
});

test("私聊消息使用发送者作为会话，图片附件转为图片片段", async () => {
  const harness = createHarness();
  await harness.channel.start();

  FakeGateway.current.emit({
    op: 0,
    t: "C2C_MESSAGE_CREATE",
    d: {
      id: "m1",
      author: { user_openid: "user" },
      content: "看看这个",
      attachments: [
        { content_type: "image/png", url: "https://example.test/a.png" },
        { content_type: "video/mp4", url: "https://example.test/a.mp4" },
      ],
    },
  });
  await vi.waitFor(() => expect(harness.enqueued).toHaveLength(1));
  expect(harness.enqueued[0]).toMatchObject({
    sessionId: "qqbot:private:user",
    ctx: { conversationType: "private" },
    message: {
      unifiedMessages: [
        { type: "text", text: "看看这个" },
        { type: "image", data: { url: "https://example.test/a.png" } },
      ],
    },
  });
  harness.channel.stop();
});

test("管理员指令被渠道拦截，不进入调度", async () => {
  const harness = createHarness({ admins: ["member"] });
  const reply = vi.spyOn(QQBotClient.prototype, "reply").mockResolvedValue({ id: "reply" });
  await harness.channel.start();

  FakeGateway.current.group("m1", "/help");
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(reply.mock.calls[0]?.[1]).toBe("可用指令：\n/help 查看帮助\n/ping 检查存活");
  expect(harness.enqueued).toHaveLength(0);

  FakeGateway.current.group("m2", "/ping");
  await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  expect(reply.mock.calls[1]?.[1]).toMatch(/^pong \(\d+ms\)$/);
  harness.channel.stop();

  // 非管理员的指令文本原样进入调度。
  const other = createHarness({ admins: [] });
  await other.channel.start();
  FakeGateway.current.group("m3", "/ping");
  await vi.waitFor(() => expect(other.enqueued).toHaveLength(1));
  expect(reply).toHaveBeenCalledTimes(2);
  other.channel.stop();
});

test("未接入调度器时丢弃消息并记录日志，指令仍然可用", async () => {
  const harness = createHarness({ admins: ["member"] }, false);
  const reply = vi.spyOn(QQBotClient.prototype, "reply").mockResolvedValue({ id: "reply" });
  await harness.channel.start();

  FakeGateway.current.group("m1", "/ping");
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  FakeGateway.current.group("m2", "你好");
  await vi.waitFor(() => expect(harness.logger.warn).toHaveBeenCalledOnce());
  expect(harness.logger.warn).toHaveBeenCalledWith("消息未入队：未接入消息调度", {
    event: "message.dropped",
    messageId: "m2",
  });
  harness.channel.stop();
});

test("未配置凭证时进入扫码流程；停用会取消扫码且不标记失败", async () => {
  const harness = createHarness({ app_id: "", app_secret: "" });
  const starting = harness.channel.start();
  await vi.waitFor(() => expect(harness.states.at(-1)?.status).toBe("waiting_qr"));
  expect(harness.states.at(-1)?.qrcode_content).toContain("task_id=bind-task");

  harness.channel.stop();
  await expect(starting).resolves.toBeUndefined();
  expect(harness.states.map(({ status }) => status)).not.toContain("failed");
  expect(harness.saved).toEqual([]);
});

test("扫码成功后写入配置并连接", async () => {
  const harness = createHarness({ app_id: "", app_secret: "" });
  const starting = harness.channel.start();
  await vi.waitFor(() => expect(harness.states.at(-1)?.status).toBe("waiting_qr"));

  harness.poll.resolve(bindingResult(harness.bindKey()));
  await starting;
  expect(harness.saved).toEqual([{ appId: "scanned-app", appSecret: "scanned-secret" }]);
  expect(harness.config).toMatchObject({ app_id: "scanned-app", app_secret: "scanned-secret" });
  expect(harness.states.at(-1)).toEqual({ status: "ready", qrcode_content: undefined, error: undefined });
  expect(FakeGateway.current.readyState).toBe(1);
  harness.channel.stop();
});

test("重新启动会取代仍在等待扫码的上一次启动", async () => {
  const harness = createHarness({ app_id: "", app_secret: "" });
  const first = harness.channel.start();
  await vi.waitFor(() => expect(harness.states.at(-1)?.status).toBe("waiting_qr"));
  const firstStates = harness.states.length;

  const second = harness.channel.start();
  await vi.waitFor(() => expect(harness.states.length).toBeGreaterThan(firstStates));
  await expect(first).resolves.toBeUndefined();
  expect(harness.states.slice(firstStates).map(({ status }) => status)).not.toContain("failed");

  harness.poll.resolve(bindingResult(harness.bindKey()));
  await second;
  expect(harness.saved).toHaveLength(1);
  harness.channel.stop();
});
