import { relative } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type {
  Agent,
  AgentCapabilities,
  AgentInput,
  Bot,
  ChannelReplyContext,
  MediaKind,
  MediaMap,
  MessageContent,
  PendingMessage,
  UnifiedInboundMessage,
  Workspace,
} from "message-contract";
import { sleep } from "utils/time";
import type { DispatchSettings } from "../../shared/status.ts";
import { deliverReply } from "./reply-delivery.ts";

type MediaResource = {
  url: string;
  kind: MediaKind;
};

export interface QueueLoopOptions {
  settings: DispatchSettings;
  /** 当前接入的 Agent；未接入时保留队列，接入后再触发。 */
  getAgent(): Agent | undefined;
  /** 媒体缓存所在的工作区，同时是 Agent 的工作目录。 */
  workspace: Workspace;
  capabilities: AgentCapabilities;
  logger: Logger;
}

export interface QueueLoopStats {
  sessions: number;
  pendingMessages: number;
  activeTurns: number;
  completedTurns: number;
  failedTurns: number;
  droppedMessages: number;
}

/**
 * 创建媒体资源处理器。
 * 只下载媒体，不预先理解内容，由 Agent 根据本地路径决定如何处理。
 *
 * 注意：
 * - singleflight 只复用下载结果
 * - 不把当前 process 的 resultMap 写入逻辑放进 singleflight 内部，
 *   否则并发复用 Promise 时，其他调用方的资源不会被写入自己的 resultMap
 */
function createMediaProcessor(workspace: Workspace, logger: Logger) {
  const pendingDownloads = new Map<string, Promise<{ realPath: string } | null>>();

  async function singleFlight<K, V>(map: Map<K, Promise<V>>, key: K, fn: () => Promise<V>): Promise<V> {
    const existing = map.get(key);
    if (existing) return existing;

    const promise = fn().finally(() => map.delete(key));
    map.set(key, promise);
    return promise;
  }

  async function process(resources: MediaResource[]): Promise<MediaMap> {
    const resultMap: MediaMap = new Map();
    if (resources.length === 0) return resultMap;

    // 并发下载（单飞去重）
    // 这里按 kind:url 去重，避免同一个 URL 被图片和视频以不同限制处理时互相干扰。
    const downloaded = await Promise.all(
      resources.map(({ url, kind }) =>
        singleFlight(pendingDownloads, `${kind}:${url}`, async (): Promise<{ realPath: string } | null> => {
          try {
            if (kind === "image") {
              return await workspace.downloadToCache(url, { limit: 5 * 1024 * 1024 });
            } else if (kind === "video") {
              return await workspace.downloadToCache(url, { limit: 20 * 1024 * 1024 });
            } else if (kind === "audio") {
              return await workspace.downloadToCache(url, { limit: 5 * 1024 * 1024 });
            }
            return null;
          } catch (error) {
            logger.error("下载失败", { event: "media.download.failed", url, kind });
            return null;
          }
        }).then((res) => (res ? { url, kind, ...res } : null)),
      ),
    );

    for (const item of downloaded) {
      if (!item) continue;
      resultMap.set(item.url, {
        kind: item.kind,
        path: item.realPath,
      });
    }

    return resultMap;
  }

  return process;
}

type ProcessMediaAssets = ReturnType<typeof createMediaProcessor>;

function prepareMessageResources(message: PendingMessage, processMediaAssets: ProcessMediaAssets): Promise<MediaMap> {
  if (message.resourcesPromise) return message.resourcesPromise;

  const resources = new Map<string, MediaResource>();

  const extractResources = (segments: UnifiedInboundMessage[]) => {
    for (const seg of segments) {
      if (seg.type === "image") {
        resources.set(`image:${seg.data.url}`, {
          url: seg.data.url,
          kind: "image",
        });
      } else if (seg.type === "video") {
        resources.set(`video:${seg.data.url}`, {
          url: seg.data.url,
          kind: "video",
        });
      } else if (seg.type === "audio") {
        resources.set(`audio:${seg.data.url}`, {
          url: seg.data.url,
          kind: "audio",
        });
      } else if (seg.type === "reply") {
        extractResources(seg.data.segments);
      }
    }
  };

  extractResources(message.unifiedMessages);
  message.resourcesPromise = processMediaAssets(Array.from(resources.values()));
  return message.resourcesPromise;
}

function conciseErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const concise = message.replace(/\s+/g, " ").trim();
  if (!concise) return "未知错误";
  return concise.length > 120 ? `${concise.slice(0, 120)}…` : concise;
}

async function notifyProcessingError(logger: Logger, ctx: ChannelReplyContext, error: unknown) {
  try {
    await ctx.reply([`处理失败：${conciseErrorMessage(error)}`]);
  } catch (replyError) {
    logger.error("发送错误反馈失败", { event: "error.reply.failed" });
  }
}

function buildInput(batch: PendingMessage[], mediaMap: MediaMap, agentCwd: string): AgentInput {
  const formatMessage = (segments: UnifiedInboundMessage[]): MessageContent[] => {
    return segments.flatMap((seg): MessageContent[] => {
      if (seg.type === "text") {
        return [{ type: "text", text: seg.text }];
      } else if (seg.type === "at") {
        return [{ type: "mention", userId: seg.data.userId, nickname: seg.data.nickname }];
      } else if (seg.type === "image" || seg.type === "video" || seg.type === "audio") {
        const media = mediaMap.get(seg.data.url);
        const path =
          media?.path && seg.type === "image" ? relative(agentCwd, media.path).replaceAll("\\", "/") : media?.path;
        if (path) return [{ type: seg.type, path }];
        return [{ type: seg.type }];
      } else if (seg.type === "json") {
        return [{ type: "card", json: seg.data.json }];
      } else if (seg.type === "reply") {
        const content = formatMessage(seg.data.segments);
        const { userId, nickname } = seg.data;
        if (userId !== undefined || nickname !== undefined) {
          const sender: { id?: string; nickname?: string } = {};
          if (userId !== undefined) sender.id = userId;
          if (nickname !== undefined) sender.nickname = nickname;
          return [{ type: "reply", sender, content }];
        }
        return [{ type: "reply", content }];
      }

      return [];
    });
  };

  return {
    messages: batch.map((msg) => ({
      sender: { id: msg.userId, nickname: msg.nickname },
      time: msg.date,
      content: formatMessage(msg.unifiedMessages),
    })),
  };
}

async function prepareInput(batch: PendingMessage[], processMediaAssets: ProcessMediaAssets, agentCwd: string) {
  // 普通批次与中途插入批次必须经过同一套媒体处理，避免 steering 消息丢失附件上下文。
  const mediaMaps = await Promise.all(batch.map((message) => prepareMessageResources(message, processMediaAssets)));
  const mediaMap: MediaMap = new Map();
  for (const map of mediaMaps) {
    for (const [url, info] of map) {
      mediaMap.set(url, info);
    }
  }
  return buildInput(batch, mediaMap, agentCwd);
}

interface SchedulerOptions<T, C> {
  /** 队列最大长度，超容时丢弃最旧任务。 */
  maxQueue: number;
  logger: Logger;
  onError?: (error: unknown, ctx: C) => Promise<void>;
  onDrop?: (item: T) => void;
  onTurn?: (outcome: "completed" | "failed") => void;
}

interface Scheduler<T, C> {
  enqueue(item: T): void;
  arm(ctx: C): void;
  snapshot(): T[];
  takeArmed(): { batch: T[]; ctx: C } | undefined;
  run(): Promise<void>;
  /** 收紧或放宽队列容量；收紧时丢弃最旧的消息。 */
  setMaxQueue(maxQueue: number): void;
  stop(): void;
}

/**
 * 创建一个任务调度器。
 * 只关心三件事：收集任务、收到 arm 信号时执行、对外提供队列快照。
 * 防抖、触发条件判定等业务逻辑全部由调用方负责。
 *
 * @param process - 批处理回调，接收一批任务与触发时保存的上下文；返回 false 表示批次未被处理
 * @param options - 队列容量、日志与错误回调
 */
function createScheduler<T, C>(
  process: (batch: T[], ctx: C) => Promise<unknown>,
  options: SchedulerOptions<T, C>,
): Scheduler<T, C> {
  const { onError } = options;
  let { maxQueue } = options;
  const queue: T[] = [];

  let wake: (() => void) | null = null;
  let armed = false;
  let currentCtx: C | null = null;
  let stopped = false;

  /**
   * 主循环：未 armed 时挂起等待；收到 arm 后取出整批任务交给 process 处理。
   */
  async function run() {
    while (!stopped) {
      if (!armed) {
        await new Promise<void>((r) => {
          wake = r;
        });
        if (stopped) return;
      }

      const next = takeArmed();
      if (!next) continue;

      try {
        const handled = await process(next.batch, next.ctx);
        if (handled !== false) options.onTurn?.("completed");
      } catch (error) {
        options.logger.error("处理批次出错", { event: "turn.failed" });
        options.onTurn?.("failed");
        await onError?.(error, next.ctx);
      }
    }
  }

  function takeArmed() {
    if (!armed) return;

    // 原子取走当前已触发批次，保证 scheduler 主循环和运行中的 agent 不会重复消费同一批消息。
    const batch = queue.splice(0);
    const ctx = currentCtx;
    armed = false;
    currentCtx = null;

    if (batch.length === 0 || !ctx) return;
    return { batch, ctx };
  }

  function enqueue(item: T) {
    while (queue.length >= maxQueue) {
      const dropped = queue.shift();
      if (dropped !== undefined) options.onDrop?.(dropped);
    }
    queue.push(item);
  }

  /**
   * 触发执行：通知调度器消费当前队列中的全部消息。
   */
  function arm(ctx: C) {
    armed = true;
    currentCtx = ctx;
    if (wake) {
      wake();
      wake = null;
    }
  }

  return {
    enqueue,
    arm,
    snapshot: () => [...queue],
    takeArmed,
    run,
    setMaxQueue(next) {
      maxQueue = next;
      while (queue.length > maxQueue) {
        const dropped = queue.shift();
        if (dropped !== undefined) options.onDrop?.(dropped);
      }
    },
    stop() {
      stopped = true;
      wake?.();
      wake = null;
    },
  };
}

interface BotHandle {
  bot: Bot;
  readonly pending: number;
  readonly active: boolean;
  hasTrigger(): boolean;
  retrigger(): void;
  setMaxQueue(maxQueue: number): void;
  stop(): void;
}

/**
 * 创建消息调度循环：为每个会话维护一个机器人实例。
 *
 * 机器人内部通过调度器收集并批处理待处理消息，每个批次会：
 * 1. 递归提取消息中的图片、视频和音频 URL（包括回复引用）
 * 2. 下载媒体资源，不自动转述
 * 3. 将本地路径写入结构化输入，交给注入的 Agent 自行处理
 * 4. 将回复文本通过 ctx.reply 逐段发送
 */
export function createQueueLoop(options: QueueLoopOptions) {
  const { logger, workspace, getAgent, capabilities } = options;
  const agentCwd = workspace.root;
  const processMediaAssets = createMediaProcessor(workspace, logger);
  const bots = new Map<string, BotHandle>();
  const stopController = new AbortController();
  const counts = { completedTurns: 0, failedTurns: 0, droppedMessages: 0 };
  let settings = options.settings;
  let stopped = false;

  function createBot(sessionId: string): BotHandle {
    let active = false;

    async function processBatch(batch: PendingMessage[], ctx: ChannelReplyContext): Promise<boolean> {
      // 触发与处理之间几乎没有窗口，这里只防御停用与并发注销的极端情况：
      // 未处理的批次丢弃，不计入完成数；Agent 稍后接入时由新消息重新触发。
      if (stopped) return false;
      const agent = getAgent();
      if (!agent) return false;
      const input = await prepareInput(batch, processMediaAssets, agentCwd);
      const cancelTyping = await ctx.setTyping();
      // 调度器停用时通知 Agent 结束本轮；Agent 自行决定如何尽快收尾。
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, stopController.signal]);
      active = true;
      try {
        const onReply = (output: Parameters<typeof deliverReply>[0]) =>
          deliverReply(output, ctx, { capabilities, logger });
        const sendFile = ctx.sendFile;
        const nextPrompt = async () => {
          const next = scheduler.takeArmed();
          if (!next) return;
          const steeringInput = await prepareInput(next.batch, processMediaAssets, agentCwd);
          logger.debug("工具循环中插入用户输入", {
            event: "turn.steered",
            sessionId,
            messageCount: next.batch.length,
          });
          return steeringInput;
        };
        await agent.run({ sessionId, input, onReply, nextPrompt, sendFile, signal });
      } finally {
        controller.abort();
        active = false;
        await cancelTyping();
      }
      return true;
    }

    const scheduler = createScheduler(processBatch, {
      maxQueue: settings.max_queue,
      logger,
      onDrop(message) {
        counts.droppedMessages++;
        logger.warn("会话队列已满，丢弃最旧的消息", { event: "message.dropped", sessionId, userId: message.userId });
      },
      onTurn(outcome) {
        if (outcome === "completed") counts.completedTurns++;
        else counts.failedTurns++;
      },
      onError: (error, ctx) => notifyProcessingError(logger, ctx, error),
    });
    scheduler.run().catch(() => logger.error("scheduler 运行失败", { event: "scheduler.failed", sessionId }));

    let lastMsgAt = Date.now();
    let processingTrigger = false;
    let messageVersion = 0;
    let lastCtx: ChannelReplyContext | undefined;

    async function triggerLoop(ctx: ChannelReplyContext) {
      if (processingTrigger) return;
      processingTrigger = true;

      try {
        while (true) {
          // 等待用户停止输入，合并防抖窗口内的消息。
          while (Date.now() - lastMsgAt < settings.debounce_ms) {
            await sleep(100, stopController.signal);
          }
          if (stopped) break;

          const queueSnapshot = scheduler.snapshot();
          // 普通群聊消息只积压上下文，私聊或 @ 机器人才触发回复。
          if (!queueSnapshot.some((message) => message.isAt)) break;
          // Agent 未接入时保留队列，接入后由 retrigger 补触发。
          if (!getAgent()) break;

          const version = messageVersion;
          await Promise.all(queueSnapshot.map((message) => prepareMessageResources(message, processMediaAssets)));
          // 下载期间收到新消息时，重新防抖并处理完整队列。
          if (version !== messageVersion) continue;

          scheduler.arm(ctx);
          break;
        }
      } catch (err) {
        if (!stopped) {
          logger.error("触发判定失败", { event: "trigger.failed", sessionId });
          await notifyProcessingError(logger, ctx, err);
        }
      } finally {
        processingTrigger = false;
      }
    }

    return {
      bot: {
        enqueue(message, ctx) {
          lastCtx = ctx;
          // 私聊始终立即准备资源；群聊可延迟到消息实际触发回复时再下载，以节省带宽。
          if (ctx.conversationType === "private" || settings.preprocess_group_media) {
            void prepareMessageResources(message, processMediaAssets);
          }

          scheduler.enqueue(message);

          // 更新状态，触发循环
          lastMsgAt = Date.now();
          messageVersion++;

          void triggerLoop(ctx);
        },
      },
      get pending() {
        return scheduler.snapshot().length;
      },
      get active() {
        return active;
      },
      hasTrigger() {
        return scheduler.snapshot().some((message) => message.isAt);
      },
      retrigger() {
        if (lastCtx) void triggerLoop(lastCtx);
      },
      setMaxQueue(maxQueue) {
        scheduler.setMaxQueue(maxQueue);
      },
      stop() {
        scheduler.stop();
      },
    };
  }

  function getBot(sessionId: string): Bot {
    let handle = bots.get(sessionId);
    if (!handle) {
      handle = createBot(sessionId);
      bots.set(sessionId, handle);
    }
    return handle.bot;
  }

  return {
    getBot,
    configure(next: DispatchSettings) {
      settings = next;
      for (const bot of bots.values()) bot.setMaxQueue(next.max_queue);
    },
    /** Agent 接入后，为积压了触发消息的会话补触发。 */
    retrigger() {
      for (const bot of bots.values()) {
        if (bot.hasTrigger()) bot.retrigger();
      }
    },
    stats(): QueueLoopStats {
      let pendingMessages = 0;
      let activeTurns = 0;
      for (const bot of bots.values()) {
        pendingMessages += bot.pending;
        if (bot.active) activeTurns++;
      }
      return { sessions: bots.size, pendingMessages, activeTurns, ...counts };
    },
    stop() {
      stopped = true;
      stopController.abort();
      for (const bot of bots.values()) bot.stop();
    },
  };
}

export type QueueLoop = ReturnType<typeof createQueueLoop>;
