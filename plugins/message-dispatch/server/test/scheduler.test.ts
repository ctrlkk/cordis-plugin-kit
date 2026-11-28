import type { AgentTurn, IncomingMessage, ReplyRoute } from "message-contract";
import { afterEach, expect, test, vi } from "vitest";
import { createScheduler } from "../src/scheduler.ts";

function message(id: string, sessionId = "group", triggersReply = true): IncomingMessage {
  return {
    id, sessionId, triggersReply,
    channel: "test",
    conversationType: "group",
    sender: { id: "sender" },
    receivedAt: "2026-11-28T00:00:00Z",
    parts: [{ type: "text", text: id }],
  };
}

const route = (signal = new AbortController().signal) => ({
  signal,
  sendText: vi.fn<ReplyRoute["sendText"]>().mockResolvedValue(undefined),
});

afterEach(() => vi.useRealTimers());

test("only a trigger runs the batch, and the latest trigger owns its reply", async () => {
  vi.useFakeTimers();
  const scheduler = createScheduler({ debounceMs: 100, maxQueue: 3 });
  const trigger = route();
  const context = route();
  const run = vi.fn(async (turn: AgentTurn) => turn.reply("reply"));
  expect(scheduler.service.submit(message("unavailable"), context)).toBe("no-runner");
  scheduler.service.registerRunner("test", run);
  scheduler.service.submit(message("discarded", "group", false), context);
  await vi.advanceTimersByTimeAsync(100);
  expect(run).not.toHaveBeenCalled();
  scheduler.service.submit(message("older trigger"), context);
  scheduler.service.submit(message("latest trigger"), trigger);
  await vi.advanceTimersByTimeAsync(50);
  scheduler.service.submit(message("context", "group", false), context);
  await vi.advanceTimersByTimeAsync(50);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(50);
  const [turn] = run.mock.calls[0]!;
  expect(turn.sessionId).toBe("group");
  expect(turn.messages.map(({ id }) => id)).toEqual(["older trigger", "latest trigger", "context"]);
  expect(trigger.sendText).toHaveBeenCalledOnce();
  expect(context.sendText).not.toHaveBeenCalled();
  expect(scheduler.status()).toMatchObject({ completedTurns: 1, pendingMessages: 0, overflowMessages: 1 });
  scheduler.stop();
});

test("different sessions can run together; the same session waits even across Runner replacement", async () => {
  vi.useFakeTimers();
  const scheduler = createScheduler({ debounceMs: 100, maxQueue: 3 });
  const channel = new AbortController();
  const delivery = route(channel.signal);
  const hold = Promise.withResolvers<void>();
  const run = vi.fn(async (turn: AgentTurn) => {
    if (turn.sessionId === "group") await hold.promise;
    await turn.reply("reply");
  });
  const remove = scheduler.service.registerRunner("first", run);
  scheduler.service.submit(message("one"), delivery);
  await vi.advanceTimersByTimeAsync(100);
  scheduler.service.submit(message("discarded when the Runner leaves"), delivery);
  scheduler.service.submit(message("parallel", "other"), delivery);
  await vi.advanceTimersByTimeAsync(100);
  expect(run.mock.calls.map(([turn]) => turn.sessionId)).toEqual(["group", "other"]);
  expect(delivery.sendText).toHaveBeenCalledOnce();

  remove();
  expect(run.mock.calls[0]![0].signal.aborted).toBe(true);
  expect(scheduler.status().pendingMessages).toBe(0);
  const nextRun = vi.fn<(_: AgentTurn) => Promise<void>>().mockResolvedValue(undefined);
  scheduler.service.registerRunner("next", nextRun);
  const nextDelivery = route();
  scheduler.service.submit(message("next"), nextDelivery);
  await vi.advanceTimersByTimeAsync(100);
  expect(nextRun).not.toHaveBeenCalled();

  hold.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(nextRun.mock.calls[0]![0].messages.map(({ id }) => id)).toEqual(["next"]);
  expect(delivery.sendText).toHaveBeenCalledOnce();
  expect(scheduler.status()).toMatchObject({ activeTurns: 0, failedTurns: 0, completedTurns: 2 });
  scheduler.stop();
});

test("a disconnected channel cannot trigger a queued turn or receive a late reply", async () => {
  vi.useFakeTimers();
  const scheduler = createScheduler({ debounceMs: 100, maxQueue: 3 });
  const hold = Promise.withResolvers<void>();
  const run = vi.fn(async (turn: AgentTurn) => {
    await hold.promise;
    await turn.reply("late");
  });
  scheduler.service.registerRunner("test", run);
  const activeChannel = new AbortController();
  const activeRoute = route(activeChannel.signal);
  scheduler.service.submit(message("active"), activeRoute);
  await vi.advanceTimersByTimeAsync(100);

  const pendingChannel = new AbortController();
  scheduler.service.submit(message("pending"), route(pendingChannel.signal));
  pendingChannel.abort();
  expect(scheduler.status().pendingMessages).toBe(0);
  activeChannel.abort();
  expect(run.mock.calls[0]![0].signal.aborted).toBe(true);
  hold.resolve();
  await vi.advanceTimersByTimeAsync(100);
  expect(run).toHaveBeenCalledOnce();
  expect(activeRoute.sendText).not.toHaveBeenCalled();
  expect(scheduler.status()).toMatchObject({ activeTurns: 0, failedTurns: 0, completedTurns: 0 });
  scheduler.stop();
});
