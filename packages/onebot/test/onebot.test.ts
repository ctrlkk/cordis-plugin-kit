import { normalizeMessage, OneBotApiError, OneBotClient, OneBotWebSocketClient } from "onebot";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { FakeWebSocket, flushMicrotasks, mockWebSocket } from "./helpers.ts";

afterEach(() => vi.useRealTimers());

async function connected() {
  mockWebSocket();
  const client = new OneBotWebSocketClient({ url: "ws://localhost:3001/?existing=1", accessToken: "test token" });
  onTestFinished(() => client.close());
  const connecting = client.connect();
  const socket = FakeWebSocket.instances[0]!;
  socket.open();
  await connecting;
  return { client, socket };
}

test("文本、单段、数组和消息链的规范化", () => {
  const text = { type: "text", data: { text: "hello" } } as const;
  expect(normalizeMessage("hello")).toBe("hello");
  expect(normalizeMessage(text)).toEqual([text]);
  expect(normalizeMessage([text])).toEqual([text]);
  expect(normalizeMessage({ toSegments: () => [text] })).toEqual([text]);
});

test("连接携带 access_token，并复用已建立的连接", async () => {
  const { client, socket } = await connected();
  const url = new URL(socket.url);
  expect(url.searchParams.get("access_token")).toBe("test token");
  expect(url.searchParams.get("existing")).toBe("1");
  await client.connect();
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(client.isConnected).toBe(true);
});

test("并发请求按 echo 匹配响应，数字和字符串 echo 互不混淆", async () => {
  const { client, socket } = await connected();
  const a = client.call("get_login_info", {}, { echo: 1 });
  const b = client.call("get_status", {}, { echo: "1" });
  await flushMicrotasks();
  expect(socket.packets().map((packet) => packet.action)).toEqual(["get_login_info", "get_status"]);
  socket.receive({ status: "ok", retcode: 0, data: { online: true }, echo: "1" });
  socket.receive({ status: "ok", retcode: 0, data: { user_id: 123 }, echo: 1 });
  await expect(a).resolves.toEqual({ user_id: 123 });
  await expect(b).resolves.toEqual({ online: true });
});

test("call 抛出 OneBotApiError，request 保留原始失败响应", async () => {
  const { client, socket } = await connected();
  const failure = { status: "failed", retcode: 100, data: null, wording: "failed", echo: "error" };
  const result = expect(client.call("test", {}, { echo: "error" })).rejects.toBeInstanceOf(OneBotApiError);
  await flushMicrotasks();
  socket.receive(failure);
  await result;
  const raw = client.request("test", {}, { echo: "error" });
  await flushMicrotasks();
  socket.receive(failure);
  await expect(raw).resolves.toEqual(failure);
});

test("请求超时和主动关闭都会拒绝未完成的请求", async () => {
  vi.useFakeTimers();
  const { client } = await connected();
  const timedOut = expect(client.call("test", {}, { timeoutMs: 50 })).rejects.toThrow(/超时/);
  await flushMicrotasks();
  await vi.advanceTimersByTimeAsync(50);
  await timedOut;
  const closed = expect(client.call("test")).rejects.toThrow(/关闭/);
  await flushMicrotasks();
  client.close();
  await closed;
});

test("AbortSignal 会取消 OneBot 请求并清理 echo", async () => {
  const { client, socket } = await connected();
  const controller = new AbortController();
  const request = client.call("test", {}, { echo: "cancel", signal: controller.signal });
  await flushMicrotasks();
  controller.abort(new Error("cancelled"));
  await expect(request).rejects.toThrow("cancelled");

  const next = client.call("test", {}, { echo: "cancel" });
  await flushMicrotasks();
  socket.receive({ status: "ok", retcode: 0, data: { ok: true }, echo: "cancel" });
  await expect(next).resolves.toEqual({ ok: true });
});

test("AbortSignal 也能取消尚未建立的连接等待", async () => {
  mockWebSocket();
  const client = new OneBotWebSocketClient({ url: "ws://localhost" });
  onTestFinished(() => client.close());
  const controller = new AbortController();
  const request = client.call("test", {}, { signal: controller.signal });
  controller.abort(new Error("cancelled while connecting"));

  await expect(request).rejects.toThrow("cancelled while connecting");
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test("连接建立前关闭时 connect 拒绝", async () => {
  mockWebSocket();
  const client = new OneBotWebSocketClient({ url: "ws://localhost" });
  const rejected = expect(client.connect()).rejects.toThrow(/连接建立前/);
  FakeWebSocket.instances[0]!.close();
  await rejected;
  client.close();
});

test("事件过滤、取消订阅与无效 JSON 错误分发", async () => {
  const { client, socket } = await connected();
  const privateMessage = vi.fn();
  const groupMessage = vi.fn();
  const errors = vi.fn();
  const off = client.onPrivateMessage(privateMessage);
  client.onGroupMessage(groupMessage);
  client.onError(errors);
  socket.receive({ post_type: "message", message_type: "private", user_id: 123 });
  await flushMicrotasks();
  expect(privateMessage).toHaveBeenCalledOnce();
  expect(groupMessage).not.toHaveBeenCalled();
  off();
  socket.receive({ post_type: "message", message_type: "private" });
  socket.dispatchEvent(new MessageEvent("message", { data: "not JSON" }));
  await flushMicrotasks();
  expect(privateMessage).toHaveBeenCalledOnce();
  expect(errors).toHaveBeenCalledWith(expect.any(SyntaxError));
});

test("业务中间件顺序执行，支持 stopPropagation 和回复路由", async () => {
  mockWebSocket();
  const client = new OneBotClient({ url: "ws://localhost" });
  onTestFinished(() => client.close());
  const reply = vi.spyOn(client, "sendGroupMessage").mockResolvedValue({ message_id: 1 });
  const order: string[] = [];
  client.use(async (_event, _ctx, next) => {
    order.push("before");
    await next();
    order.push("after");
  });
  client.onGroupMessage(async (_event, ctx) => {
    order.push("group");
    await ctx.reply("test reply");
    ctx.stopPropagation();
  });
  client.onEvent(() => {
    order.push("unreachable");
  });
  const connecting = client.connect();
  const socket = FakeWebSocket.instances[0]!;
  socket.open();
  await connecting;
  socket.receive({ post_type: "message", message_type: "group", group_id: 456 });
  await flushMicrotasks();
  expect(reply).toHaveBeenCalledWith(456, "test reply", undefined);
  expect(order).toEqual(["before", "group", "after"]);
});

test("请求上下文保留群请求 sub_type 和拒绝原因", async () => {
  mockWebSocket();
  const client = new OneBotClient({ url: "ws://localhost" });
  onTestFinished(() => client.close());
  const reject = vi.spyOn(client, "setGroupAddRequest").mockResolvedValue(null);
  client.onRequest("group", async (_event, ctx) => {
    await ctx.reject("no");
  });
  const connecting = client.connect();
  const socket = FakeWebSocket.instances[0]!;
  socket.open();
  await connecting;
  socket.receive({ post_type: "request", request_type: "group", sub_type: "invite", flag: "flag" });
  await flushMicrotasks();
  expect(reject).toHaveBeenCalledWith("flag", { subType: "invite", approve: false, reason: "no" });
});
