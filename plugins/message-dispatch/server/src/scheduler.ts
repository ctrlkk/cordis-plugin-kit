import { randomUUID } from "node:crypto";
import type { Logger } from "@deepseek-ai/cordis";
import type { AgentRunner, IncomingMessage, MessageDispatch, ReplyRoute } from "message-contract";
import type { DispatchSettings, DispatchStatus } from "../../shared/status.ts";

const CONTEXT_TTL_MS = 5 * 60_000;

interface Entry {
  message: IncomingMessage;
  route: ReplyRoute;
  enqueuedAt: number;
  detach(): void;
}

interface SessionQueue {
  pending: Entry[];
  timer?: ReturnType<typeof setTimeout>;
  active?: AbortController;
}

export function createScheduler(initial: DispatchSettings, logger?: Logger) {
  const sessions = new Map<string, SessionQueue>();
  let settings = initial;
  let runner: { name: string; run: AgentRunner } | undefined;
  let stopped = false;
  let completedTurns = 0;
  let failedTurns = 0;
  let overflowMessages = 0;

  function take(queue: SessionQueue, count: number) {
    const entries = queue.pending.splice(0, count);
    for (const entry of entries) entry.detach();
    return entries;
  }

  function trim(queue: SessionQueue) {
    const excess = Math.max(0, queue.pending.length - settings.maxQueue);
    overflowMessages += take(queue, excess).length;
  }

  function schedule(sessionId: string, queue: SessionQueue) {
    clearTimeout(queue.timer);
    queue.timer = undefined;
    if (queue.active) return;
    const latest = queue.pending.at(-1);
    if (!latest) {
      sessions.delete(sessionId);
      return;
    }
    const hasTrigger = queue.pending.some(({ message }) => message.triggersReply);
    const deadline = latest.enqueuedAt + (hasTrigger ? settings.debounceMs : CONTEXT_TTL_MS);
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      if (!hasTrigger) {
        take(queue, queue.pending.length);
        sessions.delete(sessionId);
        return;
      }
      void runTurn(sessionId, queue);
    }, Math.max(0, deadline - Date.now()));
  }

  async function runTurn(sessionId: string, queue: SessionQueue) {
    const current = runner;
    const trigger = queue.pending.findLast(({ message }) => message.triggersReply);
    if (!current || !trigger) return;
    const controller = new AbortController();
    queue.active = controller;
    const signal = AbortSignal.any([controller.signal, trigger.route.signal]);
    const messages = take(queue, queue.pending.length).map(({ message }) => message);
    const turnId = randomUUID();
    const startedAt = performance.now();
    const fields = {
      turnId,
      channel: trigger.message.channel,
      messageId: trigger.message.id,
      messageCount: messages.length,
    };
    let failed = false;
    try {
      logger?.info("开始执行消息批次", { event: "turn.started", ...fields });
      await current.run({
        turnId,
        sessionId,
        messages,
        signal,
        async reply(text) {
          signal.throwIfAborted();
          await trigger.route.sendText(text, signal);
        },
      });
    } catch {
      failed = true;
    } finally {
      const cancelled = signal.aborted;
      controller.abort();
      queue.active = undefined;
      schedule(sessionId, queue);
      const timing = { ...fields, durationMs: Math.round(performance.now() - startedAt) };
      if (cancelled) {
        logger?.info("消息批次已取消", { ...timing, event: "turn.cancelled" });
      } else if (failed) {
        failedTurns++;
        logger?.error("消息批次执行失败", { ...timing, event: "turn.failed" });
      } else {
        completedTurns++;
        logger?.info("消息批次已完成", { ...timing, event: "turn.completed" });
      }
    }
  }

  function clear() {
    const active: AbortController[] = [];
    for (const [sessionId, queue] of sessions) {
      take(queue, queue.pending.length);
      schedule(sessionId, queue);
      if (queue.active) active.push(queue.active);
    }
    for (const controller of active) controller.abort();
  }

  const service: MessageDispatch = {
    get runnerName() {
      return runner?.name ?? null;
    },
    registerRunner(name, run) {
      if (stopped) throw new Error("消息调度已停用。");
      if (runner) throw new Error("已有 Runner 接入消息调度。");
      const registration = { name, run };
      runner = registration;
      logger?.info("Runner 已接入消息调度", { event: "runner.registered" });
      return () => {
        if (runner !== registration) return;
        runner = undefined;
        logger?.info("Runner 已退出消息调度", { event: "runner.removed" });
        clear();
      };
    },
    submit(message, route) {
      if (stopped || route.signal.aborted) return "cancelled";
      if (!runner) return "no-runner";

      const { sessionId } = message;
      let queue = sessions.get(sessionId);
      if (!queue) {
        queue = { pending: [] };
        sessions.set(sessionId, queue);
      }
      const pendingQueue = queue;
      const onAbort = () => {
        const index = pendingQueue.pending.indexOf(entry);
        if (index === -1) return;
        pendingQueue.pending.splice(index, 1);
        schedule(sessionId, pendingQueue);
      };
      const entry: Entry = {
        message,
        route,
        enqueuedAt: Date.now(),
        detach: () => route.signal.removeEventListener("abort", onAbort),
      };
      route.signal.addEventListener("abort", onAbort, { once: true });
      queue.pending.push(entry);
      trim(queue);
      schedule(sessionId, queue);
      logger?.debug("消息已进入会话队列", {
        event: "message.queued",
        channel: message.channel,
        messageId: message.id,
        messageCount: queue.pending.length,
        debounceMs: settings.debounceMs,
      });
      return "queued";
    },
  };

  return {
    service,
    configure(next: DispatchSettings) {
      settings = next;
      for (const [sessionId, queue] of sessions) {
        trim(queue);
        schedule(sessionId, queue);
      }
    },
    status(): Omit<DispatchStatus, "testRunnerEnabled"> {
      let pendingMessages = 0;
      let activeTurns = 0;
      for (const queue of sessions.values()) {
        pendingMessages += queue.pending.length;
        if (queue.active) activeTurns++;
      }
      return {
        settings,
        runnerName: service.runnerName,
        pendingMessages,
        activeTurns,
        completedTurns,
        failedTurns,
        overflowMessages,
      };
    },
    stop() {
      stopped = true;
      runner = undefined;
      clear();
    },
  };
}
