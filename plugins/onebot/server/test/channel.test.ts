import type { Logger } from "@deepseek-ai/cordis";
import type { ChannelReplyContext, PendingMessage } from "message-contract";
import type { ReplyMedia } from "message-kit";
import { OneBotClient, type OneBotMessageEvent } from "onebot";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OneBotRuntime } from "../../shared/status.ts";
import { createOneBotChannel } from "../src/channel.ts";
import { defaults, type SnowLumaSettings } from "../src/config.ts";
import type { SnowLumaConnection } from "../src/snowluma/snowluma-connection.ts";

const mocks = vi.hoisted(() => ({ open: vi.fn() }));

// 渠道对 SnowLuma 编排的唯一依赖；external/builtin 都经由它返回连接目标。
vi.mock("../src/snowluma/snowluma-connection.ts", () => ({
  openSnowLumaConnection: mocks.open,
}));

const stopConnection = vi.fn(async () => {});
const fakeConnection: SnowLumaConnection = {
  wsUrl: "ws://onebot.invalid/",
  accessToken: "secret",
  stop: stopConnection,
};

function createHarness(initial: Partial<SnowLumaSettings> = {}, withDispatch = true) {
  const config: SnowLumaSettings = {
    ...defaults,
    enabled: true,
    mode: "external",
    ws_url: "ws://onebot.invalid/",
    token: "secret",
    // 空黑名单表示放行全部；空白名单则什么都不放行（与 fatfish 语义一致）。
    groups: { mode: "blacklist", ids: [] },
    private_chats: { mode: "blacklist", ids: [] },
    ...initial,
  };
  const states: OneBotRuntime[] = [];
  const enqueued: { sessionId: string; message: PendingMessage; ctx: ChannelReplyContext }[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const replyMedia: ReplyMedia = { openMedia: vi.fn(async () => undefined), readDataUrl: vi.fn(async () => undefined) };
  const messageHandlers: ((event: OneBotMessageEvent, ctx: unknown) => Promise<void> | void)[] = [];

  mocks.open.mockResolvedValue(fakeConnection);

  const connect = vi.spyOn(OneBotClient.prototype, "connect").mockResolvedValue(undefined);
  const close = vi.spyOn(OneBotClient.prototype, "close").mockImplementation(() => {});
  const getLoginInfo = vi
    .spyOn(OneBotClient.prototype, "getLoginInfo")
    .mockResolvedValue({ user_id: 10000, nickname: "机器人" } as never);
  const onMessage = vi.spyOn(OneBotClient.prototype, "onMessage").mockImplementation((handler) => {
    messageHandlers.push(handler as never);
    return () => {};
  });
  vi.spyOn(OneBotClient.prototype, "onOpen").mockImplementation(() => () => true);
  vi.spyOn(OneBotClient.prototype, "onClose").mockImplementation(() => () => true);
  vi.spyOn(OneBotClient.prototype, "onNotice").mockImplementation(() => () => true);

  const channel = createOneBotChannel({
    getConfig: () => config,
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
    snowlumaDir: "snowluma/app",
    runtimeDir: "snowluma/runtime",
    logger,
  });

  return { channel, states, enqueued, logger, replyMedia, config, connect, close, getLoginInfo, messageHandlers };
}

function groupEvent(overrides: Partial<OneBotMessageEvent> = {}): OneBotMessageEvent {
  return {
    message_type: "group",
    group_id: 123,
    user_id: 456,
    time: 1_000,
    sender: { nickname: "成员" },
    message: [{ type: "text", data: { text: "你好" } }],
    ...overrides,
  } as OneBotMessageEvent;
}

function fakeCtx(overrides: Record<string, unknown> = {}) {
  return {
    event: groupEvent(),
    client: { getGroupMemberInfo: vi.fn(async () => ({ nickname: "成员" })), getMessage: vi.fn() },
    reply: vi.fn(async (_message?: unknown) => undefined),
    setTyping: vi.fn(async () => () => {}),
    ...overrides,
  };
}

beforeEach(() => {
  mocks.open.mockReset();
});

afterEach(() => vi.restoreAllMocks());

test("外置模式连接后标记 external，群聊消息转交调度器", async () => {
  const harness = createHarness();
  await harness.channel.start();

  expect(mocks.open).toHaveBeenCalledOnce();
  expect(harness.states.at(-1)).toMatchObject({ status: "external" });
  expect(harness.connect).toHaveBeenCalledOnce();

  const handler = harness.messageHandlers.at(0)!;
  await handler(groupEvent(), fakeCtx());

  expect(harness.enqueued).toHaveLength(1);
  const { sessionId, message, ctx } = harness.enqueued[0]!;
  expect(sessionId).toBe("onebot:group:123");
  expect(message).toMatchObject({
    userId: "456",
    nickname: "成员",
    date: new Date(1_000_000), // OneBot 事件时间为秒
    isAt: false,
    unifiedMessages: [{ type: "text", text: "你好" }],
  });
  expect(ctx).toMatchObject({ platform: "onebot", conversationType: "group", selfId: "10000" });
  harness.channel.stop();
  expect(harness.close).toHaveBeenCalledOnce();
  expect(stopConnection).toHaveBeenCalledOnce();
});

test("@机器人 的群消息被标记为触发，管理员指令被渠道拦截", async () => {
  const harness = createHarness({ admins: ["456"] });
  await harness.channel.start();
  const handler = harness.messageHandlers.at(0)!;

  const atEvent = groupEvent({
    message: [
      { type: "at", data: { qq: "10000" } },
      { type: "text", data: { text: "/ping" } },
    ],
  } as Partial<OneBotMessageEvent>);
  const ctx = fakeCtx();
  await handler(atEvent, ctx);
  await vi.waitFor(() => expect(ctx.reply).toHaveBeenCalledOnce());
  expect(ctx.reply.mock.calls[0]?.[0]).toMatch(/^pong \(\d+ms\)$/);
  expect(harness.enqueued).toHaveLength(0);
  harness.channel.stop();
});

test("黑名单中的群成员不触发任何处理", async () => {
  const harness = createHarness({ group_members: { mode: "blacklist", ids: ["456"] } });
  await harness.channel.start();
  const handler = harness.messageHandlers.at(0)!;
  await handler(groupEvent(), fakeCtx());
  expect(harness.enqueued).toHaveLength(0);
  harness.channel.stop();
});

test("私聊消息直接触发并入队", async () => {
  const harness = createHarness();
  await harness.channel.start();
  const handler = harness.messageHandlers.at(0)!;
  await handler(
    {
      message_type: "private",
      user_id: 789,
      time: 2_000,
      sender: { nickname: "用户" },
      message: [{ type: "text", data: { text: "在吗" } }],
    } as OneBotMessageEvent,
    fakeCtx(),
  );
  expect(harness.enqueued).toHaveLength(1);
  expect(harness.enqueued[0]).toMatchObject({
    sessionId: "onebot:private:789",
    ctx: { conversationType: "private" },
    message: { isAt: true, unifiedMessages: [{ type: "text", text: "在吗" }] },
  });
  harness.channel.stop();
});

test("登录账号与 qq_id 不一致时进入失败状态", async () => {
  const harness = createHarness({ qq_id: "99999" });
  await harness.channel.start();
  expect(harness.states.at(-1)?.status).toBe("failed");
  expect(harness.states.at(-1)?.error).toContain("不一致");
  expect(harness.messageHandlers).toHaveLength(0);
  harness.channel.stop();
});

test("SnowLuma 连接失败时进入失败状态并清理", async () => {
  const harness = createHarness();
  mocks.open.mockRejectedValue(new Error("SnowLuma 启动失败"));
  await harness.channel.start();
  expect(harness.states.at(-1)).toMatchObject({ status: "failed", error: "SnowLuma 启动失败" });
  expect(harness.connect).not.toHaveBeenCalled();
  harness.channel.stop();
});

test("未接入调度器时丢弃消息并记录日志，指令仍然可用", async () => {
  const harness = createHarness({ admins: ["456"] }, false);
  await harness.channel.start();
  const handler = harness.messageHandlers.at(0)!;
  const ctx = fakeCtx();

  await handler(
    groupEvent({
      message: [
        { type: "at", data: { qq: "10000" } },
        { type: "text", data: { text: "/ping" } },
      ],
    } as Partial<OneBotMessageEvent>),
    ctx,
  );
  await vi.waitFor(() => expect(ctx.reply).toHaveBeenCalledOnce());

  await handler(groupEvent(), fakeCtx());
  await vi.waitFor(() => expect(harness.logger.warn).toHaveBeenCalledOnce());
  expect(harness.logger.warn).toHaveBeenCalledWith("消息未入队：未接入消息调度", { event: "message.dropped" });
  harness.channel.stop();
});
