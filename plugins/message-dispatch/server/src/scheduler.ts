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

export function createScheduler(initial: DispatchSettings) {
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
    try {
      await current.run({
        sessionId,
        messages,
        signal,
        async reply(text) {
          signal.throwIfAborted();
          await trigger.route.sendText(text, signal);
        },
      });
      if (!signal.aborted) completedTurns++;
    } catch {
      if (!signal.aborted) failedTurns++;
    } finally {
      controller.abort();
      queue.active = undefined;
      schedule(sessionId, queue);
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
      return () => {
        if (runner !== registration) return;
        runner = undefined;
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
