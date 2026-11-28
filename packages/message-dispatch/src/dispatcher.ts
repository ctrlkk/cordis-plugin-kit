import type {
  AgentRunner,
  DispatchSettings,
  DispatchSnapshot,
  EnqueueResult,
  InboundMessage,
  MessageDelivery,
  MessageDispatch,
} from "./types.ts";

export const DEFAULT_DISPATCH_SETTINGS: Readonly<DispatchSettings> = { maxQueue: 10, debounceMs: 1000 };

interface QueuedMessage {
  message: InboundMessage;
  delivery: MessageDelivery;
  detach(): void;
}

interface Session {
  pending: QueuedMessage[];
  lastEnqueuedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  active?: AbortController;
}

export interface MessageDispatcher extends MessageDispatch {
  configure(settings: DispatchSettings): void;
  snapshot(): DispatchSnapshot;
  stop(): void;
}

export function createMessageDispatcher(initial = DEFAULT_DISPATCH_SETTINGS): MessageDispatcher {
  const sessions = new Map<string, Session>();
  let settings = { ...initial };
  let runner: { execute: AgentRunner } | undefined;
  let stopped = false;
  let failedTurns = 0;

  function takePending(session: Session, count: number) {
    const batch = session.pending.splice(0, count);
    for (const item of batch) item.detach();
    return batch;
  }

  function schedule(id: string, session: Session) {
    clearTimeout(session.timer);
    session.timer = undefined;
    if (session.active) return;
    if (!session.pending.length) {
      sessions.delete(id);
      return;
    }
    // 群聊中未触发回复的消息作为上下文保留，等下一条触发消息一起消费。
    if (!runner || !session.pending.some(({ message }) => message.triggersReply)) return;
    const delay = Math.max(0, session.lastEnqueuedAt + settings.debounceMs - Date.now());
    session.timer = setTimeout(() => {
      session.timer = undefined;
      void run(id, session);
    }, delay);
  }

  async function run(id: string, session: Session) {
    const currentRunner = runner;
    const trigger = session.pending.findLast(({ message }) => message.triggersReply);
    if (!currentRunner || !trigger) return;

    const active = new AbortController();
    session.active = active;
    const signal = AbortSignal.any([active.signal, trigger.delivery.signal]);
    const batch = takePending(session, session.pending.length);
    try {
      await currentRunner.execute({
        messages: batch.map(({ message }) => message),
        signal,
        async reply(text) {
          signal.throwIfAborted();
          await trigger.delivery.reply(text, signal);
        },
      });
    } catch {
      if (!signal.aborted) failedTurns += 1;
    } finally {
      active.abort();
      session.active = undefined;
      schedule(id, session);
    }
  }

  function enqueue(message: InboundMessage, delivery: MessageDelivery): EnqueueResult {
    if (!runner || delivery.signal.aborted) return "unavailable";

    const id = message.sessionId;
    let session = sessions.get(id);
    if (!session) {
      session = { pending: [], lastEnqueuedAt: 0 };
      sessions.set(id, session);
    }
    const queue = session;
    const cancel = () => {
      const index = queue.pending.indexOf(item);
      if (index < 0) return;
      queue.pending.splice(index, 1);
      schedule(id, queue);
    };
    const item: QueuedMessage = {
      message,
      delivery,
      detach: () => delivery.signal.removeEventListener("abort", cancel),
    };
    delivery.signal.addEventListener("abort", cancel, { once: true });

    // 每条消息都会刷新防抖窗口；达到容量时保留最新的消息。
    takePending(queue, Math.max(0, queue.pending.length + 1 - settings.maxQueue));
    queue.pending.push(item);
    queue.lastEnqueuedAt = Date.now();
    schedule(id, queue);
    return "accepted";
  }

  function clearWork() {
    const active: AbortController[] = [];
    for (const [id, session] of sessions) {
      takePending(session, session.pending.length);
      schedule(id, session);
      if (session.active) active.push(session.active);
    }
    for (const controller of active) controller.abort();
  }

  function registerRunner(execute: AgentRunner) {
    if (stopped) throw new Error("消息调度已停用");
    if (runner) throw new Error("已有 Agent 执行器注册");
    const registration = { execute };
    runner = registration;
    return () => {
      if (runner !== registration) return;
      runner = undefined;
      clearWork();
    };
  }

  return {
    get runnerAvailable() {
      return runner !== undefined;
    },
    enqueue,
    registerRunner,
    configure(next) {
      settings = { ...next };
      for (const [id, session] of sessions) {
        takePending(session, Math.max(0, session.pending.length - settings.maxQueue));
        schedule(id, session);
      }
    },
    snapshot() {
      let queuedMessages = 0;
      let queuedSessions = 0;
      let runningSessions = 0;
      for (const session of sessions.values()) {
        queuedMessages += session.pending.length;
        if (session.pending.length) queuedSessions += 1;
        if (session.active) runningSessions += 1;
      }
      return {
        settings: { ...settings },
        runnerAvailable: runner !== undefined,
        queuedMessages,
        queuedSessions,
        runningSessions,
        failedTurns,
      };
    },
    stop() {
      stopped = true;
      runner = undefined;
      clearWork();
    },
  };
}
