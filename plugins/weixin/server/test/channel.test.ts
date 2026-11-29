import type { Logger } from "@deepseek-ai/cordis";
import type { ChannelReplyContext, PendingMessage } from "message-contract";
import type { ReplyMedia } from "message-kit";
import { WeixinClient, type WeixinCredentials, type WeixinInboundMessage, type WeixinQrLoginEvents } from "weixin";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WeixinRuntime } from "../../shared/status.ts";
import { createWeixinChannel } from "../src/channel.ts";
import { defaults, type WeixinConfig } from "../src/config.ts";

const mocks = vi.hoisted(() => ({ login: vi.fn() }));

// 渠道只从 weixin 包导入 loginWithQr；其余导出保持真实实现。
vi.mock("weixin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("weixin")>()),
  loginWithQr: mocks.login,
}));

/** 与真实登录一致的句柄：测试直接驱动事件，或用凭证/错误结束登录。 */
interface LoginControl {
  events: WeixinQrLoginEvents;
  resolve(credentials: WeixinCredentials): void;
  reject(error: unknown): void;
}

let loginControl: LoginControl | null = null;

beforeEach(() => {
  loginControl = null;
  mocks.login.mockImplementation((events: WeixinQrLoginEvents) => {
    return new Promise<WeixinCredentials>((resolve, reject) => {
      loginControl = { events, resolve, reject };
      // 与真实实现一致：等待验证码被取消（拒绝）会终结整个登录流程。
      void events.waitForVerifyCode().catch(reject);
    });
  });
});

function inbound(overrides: Partial<WeixinInboundMessage> = {}): WeixinInboundMessage {
  return {
    message: { from_user_id: "user", create_time_ms: 1_000, context_token: "ctx", message_id: 1 },
    segments: [{ type: "text", text: "你好" }],
    ...overrides,
  };
}

function createHarness(initial: Partial<WeixinConfig> = {}, withDispatch = true) {
  const config: WeixinConfig = { ...defaults, enabled: true, ...initial };
  const states: WeixinRuntime[] = [];
  const saved: WeixinCredentials[] = [];
  const enqueued: { sessionId: string; message: PendingMessage; ctx: ChannelReplyContext }[] = [];
  const handlers: ((inbound: WeixinInboundMessage) => Promise<void>)[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const replyMedia: ReplyMedia = { openMedia: vi.fn(async () => undefined), readDataUrl: vi.fn(async () => undefined) };
  const syncStores: string[] = [];

  const channel = createWeixinChannel({
    getConfig: () => config,
    saveCredentials(credentials) {
      saved.push(credentials);
      Object.assign(config, { account_id: credentials.accountId, token: credentials.token });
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
    createSyncBufferStore: (accountId) => {
      syncStores.push(accountId);
      return { load: async () => "", save: async () => {} };
    },
    logger,
  });

  const startSpy = vi.spyOn(WeixinClient.prototype, "start").mockImplementation(async function (
    this: WeixinClient,
    handler,
  ) {
    handlers.push(handler);
    // 长轮询循环常态驻留，stop 时由 AbortController 结束。
    return new Promise(() => {});
  });
  const stopSpy = vi.spyOn(WeixinClient.prototype, "stop").mockResolvedValue(undefined);

  return {
    channel,
    states,
    saved,
    enqueued,
    handlers,
    syncStores,
    logger,
    replyMedia,
    config,
    startSpy,
    stopSpy,
    login: () => {
      if (!loginControl) throw new Error("登录流程尚未开始");
      return loginControl;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  loginControl = null;
});

test("已配置凭证时直接启动长轮询，停用后结束轮询", async () => {
  const harness = createHarness({ account_id: "acct", token: "tok" });
  void harness.channel.start();
  await vi.waitFor(() => expect(harness.handlers).toHaveLength(1));
  expect(harness.states.at(-1)).toEqual({ status: "ready", qrcode_content: undefined, error: undefined });
  expect(harness.syncStores).toEqual(["acct"]);
  expect(harness.saved).toEqual([]);
  expect(mocks.login).not.toHaveBeenCalled();

  harness.channel.stop();
  expect(harness.stopSpy).toHaveBeenCalledOnce();
});

test("入站消息转交调度器，引用消息转换为嵌套片段", async () => {
  const harness = createHarness({ account_id: "acct", token: "tok" });
  void harness.channel.start();
  const handler = await vi.waitFor(() => harness.handlers.at(0));

  await handler!(
    inbound({
      segments: [
        { type: "text", text: "看看这个" },
        { type: "image", data: { url: "data:image/png;base64,aaa" } },
        { type: "reply", data: { title: "引用", segments: [{ type: "text", text: "原话" }] } },
      ],
    }),
  );

  expect(harness.enqueued).toHaveLength(1);
  const { sessionId, message, ctx } = harness.enqueued[0]!;
  expect(sessionId).toBe("weixin:acct:user");
  expect(message).toEqual({
    userId: "user",
    nickname: "",
    date: new Date(1_000),
    isAt: true,
    unifiedMessages: [
      { type: "text", text: "看看这个" },
      { type: "image", data: { url: "data:image/png;base64,aaa" } },
      { type: "reply", data: { nickname: "引用", segments: [{ type: "text", text: "原话" }] } },
    ],
  });
  expect(ctx).toMatchObject({ platform: "weixin", conversationType: "private", selfId: "acct" });
});

test("管理员指令被渠道拦截，非管理员的指令文本进入调度", async () => {
  const harness = createHarness({ account_id: "acct", token: "tok", admins: ["user"] });
  const reply = vi.spyOn(WeixinClient.prototype, "reply").mockResolvedValue(undefined);
  void harness.channel.start();
  const handler = await vi.waitFor(() => harness.handlers.at(0));

  await handler!(inbound({ segments: [{ type: "text", text: "/ping" }] }));
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(reply.mock.calls[0]?.[1]).toMatch(/^pong \(\d+ms\)$/);
  expect(harness.enqueued).toHaveLength(0);

  const other = createHarness({ account_id: "acct", token: "tok" });
  void other.channel.start();
  const otherHandler = await vi.waitFor(() => other.handlers.at(0));
  await otherHandler!(inbound({ segments: [{ type: "text", text: "/ping" }] }));
  await vi.waitFor(() => expect(other.enqueued).toHaveLength(1));
  other.channel.stop();
});

test("未配置凭证时进入扫码流程，提交验证码后保存凭证并就绪", async () => {
  const harness = createHarness();
  const starting = harness.channel.start();
  await vi.waitFor(() => expect(mocks.login).toHaveBeenCalledOnce());
  const control = harness.login();

  control.events.onQrCode("https://qr.example/abc");
  expect(harness.states.at(-1)).toEqual({
    status: "waiting_qr",
    qrcode_content: "https://qr.example/abc",
    error: undefined,
  });

  control.events.onScanned();
  expect(harness.states.at(-1)).toEqual({ status: "scanned", qrcode_content: undefined, error: undefined });

  control.events.onVerifyCodeRequired();
  expect(harness.states.at(-1)).toEqual({ status: "waiting_verify_code", qrcode_content: undefined, error: undefined });

  expect(harness.channel.submitVerifyCode(" 123456 ")).toBe(true);
  control.resolve({ accountId: "acct", token: "tok" });
  await starting;

  expect(harness.saved).toEqual([{ accountId: "acct", token: "tok" }]);
  expect(harness.config).toMatchObject({ account_id: "acct", token: "tok" });
  expect(harness.states.at(-1)).toEqual({ status: "ready", qrcode_content: undefined, error: undefined });
  expect(harness.handlers).toHaveLength(1);
  harness.channel.stop();
});

test("没有等待中的登录流程时提交验证码返回 false", () => {
  const harness = createHarness();
  expect(harness.channel.submitVerifyCode("123456")).toBe(false);
});

test("停用会取消等待中的验证码，且不标记失败", async () => {
  const harness = createHarness();
  const starting = harness.channel.start();
  await vi.waitFor(() => expect(mocks.login).toHaveBeenCalledOnce());
  harness.login().events.onVerifyCodeRequired();

  harness.channel.stop();
  await starting;
  expect(harness.states.map(({ status }) => status)).not.toContain("failed");
  expect(harness.saved).toEqual([]);
});

test("重新启动会取代进行中的登录，过期的扫码结果被丢弃", async () => {
  const harness = createHarness();
  const first = harness.channel.start();
  await vi.waitFor(() => expect(mocks.login).toHaveBeenCalledOnce());
  const firstControl = harness.login();

  harness.channel.stop();
  firstControl.resolve({ accountId: "stale", token: "stale" });
  await first;
  expect(harness.saved).toEqual([]);
  expect(harness.handlers).toHaveLength(0);
});

test("未接入调度器时丢弃消息并记录日志，指令仍然可用", async () => {
  const harness = createHarness({ account_id: "acct", token: "tok", admins: ["user"] }, false);
  const reply = vi.spyOn(WeixinClient.prototype, "reply").mockResolvedValue(undefined);
  void harness.channel.start();
  const handler = await vi.waitFor(() => harness.handlers.at(0));

  await handler!(inbound({ segments: [{ type: "text", text: "/ping" }] }));
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());

  await handler!(inbound({ segments: [{ type: "text", text: "你好" }] }));
  await vi.waitFor(() => expect(harness.logger.warn).toHaveBeenCalledOnce());
  expect(harness.logger.warn).toHaveBeenCalledWith("消息未入队：未接入消息调度", {
    event: "message.dropped",
    messageId: 1,
  });
  harness.channel.stop();
});
