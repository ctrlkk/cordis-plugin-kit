import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMessageDispatcher, type AgentTurn, type InboundMessage } from "../src/index.ts";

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

test("保留群聊上下文，按最新消息防抖，向最新触发消息回复", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const dispatch = createMessageDispatcher({ maxQueue: 3, debounceMs: 100 });
  t.after(() => dispatch.stop());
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

  assert.equal(enqueue("idle", true), "unavailable");
  dispatch.registerRunner(async (turn) => {
    await turn.reply(turn.messages.map((item) => item.text).join(","));
  });
  enqueue("oldest", false);
  enqueue("context", false);
  t.mock.timers.tick(100);
  assert.equal(dispatch.snapshot().queuedMessages, 2);
  assert.deepEqual(replies, []);

  enqueue("trigger", true);
  t.mock.timers.tick(70);
  enqueue("latest", false);
  t.mock.timers.tick(30);
  assert.deepEqual(replies, []);
  t.mock.timers.tick(70);
  await setImmediate();

  assert.deepEqual(replies, ["trigger:context,trigger,latest"]);
  assert.equal(dispatch.snapshot().queuedMessages, 0);
  assert.equal(dispatch.snapshot().runningSessions, 0);
});

test("同会话串行，不同会话并行，换执行器时取消旧批次", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const dispatch = createMessageDispatcher({ maxQueue: 3, debounceMs: 100 });
  t.after(() => dispatch.stop());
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
  t.mock.timers.tick(100);
  dispatch.enqueue(message("a2", "a"), delivery);
  dispatch.enqueue(message("b1", "b"), delivery);
  t.mock.timers.tick(100);
  await setImmediate();
  assert.deepEqual(calls.map((turn) => turn.messages[0]?.id), ["a1", "b1"]);
  assert.equal(dispatch.snapshot().queuedMessages, 1);

  unregister();
  assert.equal(calls[0]?.signal.aborted, true);
  await assert.rejects(() => calls[0]!.reply("已取消"));
  assert.equal(dispatch.snapshot().queuedMessages, 0);
  dispatch.registerRunner(async (turn) => {
    calls.push(turn);
    await turn.reply("新执行器");
  });
  dispatch.enqueue(message("a3", "a"), delivery);
  t.mock.timers.tick(100);
  assert.equal(calls.length, 2);

  firstTurn.resolve();
  await setImmediate();
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls.map((turn) => turn.messages[0]?.id), ["a1", "b1", "a3"]);
  assert.deepEqual(deliveries, ["新执行器"]);
});

test("渠道停用时移除未触发的消息并取消执行中的回复", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const dispatch = createMessageDispatcher({ maxQueue: 3, debounceMs: 100 });
  t.after(() => dispatch.stop());
  const channel = new AbortController();
  let active: AgentTurn | undefined;
  dispatch.registerRunner(async (turn) => {
    active = turn;
    await new Promise<void>((resolve) => turn.signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  const delivery = { signal: channel.signal, async reply() { assert.fail("已停用的渠道不应收到回复"); } };
  dispatch.enqueue(message("context", "idle", false), delivery);
  dispatch.enqueue(message("trigger", "active"), delivery);
  t.mock.timers.tick(100);
  assert.equal(dispatch.snapshot().queuedMessages, 1);
  assert.equal(dispatch.snapshot().runningSessions, 1);

  channel.abort();
  const canceled = active;
  assert(canceled);
  assert.equal(canceled.signal.aborted, true);
  await assert.rejects(() => canceled.reply("已取消"));
  await setImmediate();
  assert.equal(dispatch.snapshot().queuedMessages, 0);
  assert.equal(dispatch.snapshot().runningSessions, 0);
});
