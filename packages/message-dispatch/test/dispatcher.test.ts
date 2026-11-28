import { setImmediate } from "node:timers/promises";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { createMessageDispatcher, type AgentTurn, type InboundMessage } from "../src/index.ts";

let dispatch: ReturnType<typeof createMessageDispatcher>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(0);
  dispatch = createMessageDispatcher({ maxQueue: 3, debounceMs: 100 });
});

afterEach(() => {
  dispatch.stop();
  vi.useRealTimers();
});

function message(id: string, sessionId: string, triggersReply = true): InboundMessage {
  return {
    id,
    channel: "test",
    sessionId,
    conversationType: "group",
    senderId: "sender",
    receivedAt: new Date().toISOString(),
    text: id,
    attachments: [],
    triggersReply,
  };
}

test("保留群聊上下文，按最新消息防抖，向最新触发消息回复", async () => {
  const signal = new AbortController().signal;
  const replies: string[] = [];
  function enqueue(id: string, triggersReply: boolean) {
    return dispatch.enqueue(message(id, "group", triggersReply), {
      signal,
      async reply(text) {
        replies.push(`${id}:${text}`);
      },
    });
  }

  expect(enqueue("idle", true)).toBe("unavailable");
  dispatch.registerRunner(async (turn) => {
    await turn.reply(turn.messages.map((item) => item.text).join(","));
  });
  enqueue("oldest", false);
  enqueue("context", false);
  vi.advanceTimersByTime(100);
  expect(dispatch.snapshot().queuedMessages).toBe(2);
  expect(replies).toEqual([]);

  enqueue("trigger", true);
  vi.advanceTimersByTime(70);
  enqueue("latest", false);
  vi.advanceTimersByTime(30);
  expect(replies).toEqual([]);
  vi.advanceTimersByTime(70);
  await setImmediate();

  expect(replies).toEqual(["trigger:context,trigger,latest"]);
  expect(dispatch.snapshot().queuedMessages).toBe(0);
  expect(dispatch.snapshot().runningSessions).toBe(0);
});

test("同会话串行，不同会话并行，换执行器时取消旧批次", async () => {
  const firstTurn = Promise.withResolvers<void>();
  const calls: AgentTurn[] = [];
  const controller = new AbortController();
  const deliveries: string[] = [];
  const delivery = {
    signal: controller.signal,
    async reply(text: string) {
      deliveries.push(text);
    },
  };
  const unregister = dispatch.registerRunner(async (turn) => {
    calls.push(turn);
    if (turn.messages[0]?.id === "a1") await firstTurn.promise;
  });

  dispatch.enqueue(message("a1", "a"), delivery);
  vi.advanceTimersByTime(100);
  dispatch.enqueue(message("a2", "a"), delivery);
  dispatch.enqueue(message("b1", "b"), delivery);
  vi.advanceTimersByTime(100);
  await setImmediate();
  expect(calls.map((turn) => turn.messages[0]?.id)).toEqual(["a1", "b1"]);
  expect(dispatch.snapshot().queuedMessages).toBe(1);

  unregister();
  const canceled = calls[0];
  assert.isDefined(canceled);
  expect(canceled.signal.aborted).toBe(true);
  await expect(canceled.reply("已取消")).rejects.toThrow();
  expect(dispatch.snapshot().queuedMessages).toBe(0);
  dispatch.registerRunner(async (turn) => {
    calls.push(turn);
    await turn.reply("新执行器");
  });
  dispatch.enqueue(message("a3", "a"), delivery);
  vi.advanceTimersByTime(100);
  expect(calls).toHaveLength(2);

  firstTurn.resolve();
  await setImmediate();
  vi.advanceTimersByTime(1);
  await setImmediate();
  expect(calls.map((turn) => turn.messages[0]?.id)).toEqual(["a1", "b1", "a3"]);
  expect(deliveries).toEqual(["新执行器"]);
});

test("渠道停用时移除未触发的消息并取消执行中的回复", async () => {
  const channel = new AbortController();
  let active: AgentTurn | undefined;
  dispatch.registerRunner(async (turn) => {
    active = turn;
    await new Promise<void>((resolve) => turn.signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  const delivery = { signal: channel.signal, async reply() { assert.fail("已停用的渠道不应收到回复"); } };
  dispatch.enqueue(message("context", "idle", false), delivery);
  dispatch.enqueue(message("trigger", "active"), delivery);
  vi.advanceTimersByTime(100);
  expect(dispatch.snapshot().queuedMessages).toBe(1);
  expect(dispatch.snapshot().runningSessions).toBe(1);

  channel.abort();
  const canceled = active;
  assert.isDefined(canceled);
  expect(canceled.signal.aborted).toBe(true);
  await expect(canceled.reply("已取消")).rejects.toThrow();
  await setImmediate();
  expect(dispatch.snapshot().queuedMessages).toBe(0);
  expect(dispatch.snapshot().runningSessions).toBe(0);
});
