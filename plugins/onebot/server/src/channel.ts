import type { Logger } from "@deepseek-ai/cordis";
import type { Bot, ChannelReplyContext, PendingMessage } from "message-contract";
import { handleCommand } from "message-kit";
import { OneBotClient, type OneBotEventContext, type OneBotMessageEvent } from "onebot";
import type { SnowLumaSettings } from "./config.ts";
import { sendOneBotFile } from "./onebot-file.ts";
import { createNicknameResolver, guessFileType, parseOneBotMessage, replyOneBot } from "./reply.ts";
import type { DispatchAttachment } from "./attachment.ts";
import { openSnowLumaConnection, type SnowLumaConnection } from "./snowluma/snowluma-connection.ts";
import type { OneBotRuntime } from "../../shared/status.ts";

function isIdInScope(id: string, scope: { mode: "whitelist" | "blacklist"; ids: string[] }): boolean {
  const isInList = scope.ids.includes(id);
  return scope.mode === "whitelist" ? isInList : !isInList;
}

/** 关闭底层 WebSocket 未必会拒绝尚未完成的请求，取消必须能独立结束等待。 */
async function waitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export interface OneBotChannelOptions {
  /** 实时读取配置；作用域与媒体开关的改动无需重连。 */
  getConfig(): SnowLumaSettings;
  onStatus(runtime: OneBotRuntime): void;
  /** 调度服务可用时返回其入口；缺失时消息被丢弃并记录日志。 */
  getDispatch(): DispatchAttachment | undefined;
  /** SnowLuma 发行包目录（builtin 模式自动下载）。 */
  snowlumaDir: string;
  /** SnowLuma 运行目录（内置 WebUI 凭据也保存在这里）。 */
  runtimeDir: string;
  logger: Logger;
}

/**
 * OneBot 渠道：external 模式直连外置 OneBot WebSocket；builtin 模式自动下载并启动
 * SnowLuma、注入本机 QQ 后接入其 OneBot 接口。入站消息经统一转换后交给消息调度。
 * start 可重复调用；新的启动会取代仍在进行中的上一次启动。
 */
export function createOneBotChannel(options: OneBotChannelOptions) {
  const { logger } = options;
  let runtime: OneBotRuntime = { status: "idle" };
  let generation = 0;
  let client: OneBotClient | undefined;
  let connection: SnowLumaConnection | undefined;
  let controller: AbortController | undefined;
  let stopping = false;

  const updateStatus = (next: OneBotRuntime) => {
    runtime = next;
    options.onStatus(next);
  };

  async function handle(
    current: number,
    event: OneBotMessageEvent,
    ctx: OneBotEventContext<OneBotMessageEvent>,
    selfId: string,
  ) {
    const eventTime = event.time ? new Date(event.time * 1000) : new Date();
    try {
      if (generation !== current || stopping) return;
      const settings = options.getConfig();
      const segments = event.message;
      const rawText = segments
        .filter((seg) => seg.type === "text")
        .map((seg) => seg.data.text)
        .join(" ")
        .trim();

      let isAt = false;
      if (event.message_type === "group") {
        if (!isIdInScope(String(event.group_id), settings.groups)) return;
        if (!isIdInScope(String(event.user_id), settings.group_members)) return;
        isAt =
          segments.some((seg) => seg.type === "at" && seg.data.qq === selfId) ||
          settings.wake_keywords.some((keyword) => rawText.includes(keyword));
      } else if (event.message_type === "private") {
        if (!isIdInScope(String(event.user_id), settings.private_chats)) return;
        isAt = true;
      } else {
        return;
      }

      if (
        isAt &&
        (await handleCommand({
          rawText,
          isAdmin: settings.admins.includes(String(event.user_id)),
          latency: event.time ? Date.now() - event.time * 1000 : 0,
          reply: async (message) => await ctx.reply(message),
        }))
      ) {
        return;
      }

      const dispatch = options.getDispatch();
      if (!dispatch) {
        logger.warn("消息未入队：未接入消息调度", { event: "message.dropped" });
        return;
      }

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        if (seg.type !== "file") continue;
        const fileType = guessFileType(seg.data.file);
        if (
          (fileType !== "image" || !settings.receive_image) &&
          (fileType !== "video" || !settings.receive_video || !isAt) &&
          (fileType !== "audio" || !settings.receive_audio)
        ) {
          continue;
        }
        const url = await (async () => {
          if (seg.data.url) return seg.data.url;
          return await (event.message_type === "group"
            ? ctx.client.getGroupFileUrl(event.group_id, seg.data.file_id)
            : ctx.client.getPrivateFileUrl(seg.data.file_id)
          ).then((res) => res.url);
        })();
        if (!url) {
          logger.warn("无法获取文件URL，跳过映射", { event: "message.file.skipped", fileId: seg.data.file_id });
          continue;
        }
        segments[i] =
          fileType === "audio"
            ? { ...seg, data: { ...seg.data, url } }
            : {
                type: fileType,
                data: {
                  file: seg.data.file_id,
                  url,
                  ...(seg.data.file_size !== undefined ? { file_size: seg.data.file_size } : {}),
                },
              };
      }

      const unified = await parseOneBotMessage(
        segments,
        createNicknameResolver(ctx.client, event),
        async (id) => {
          const { user_id, message } = await ctx.client.getMessage(Number(id));
          return { userId: user_id, message };
        },
        async (file) => {
          const info = await ctx.client.getRecordInfo(file);
          if (!info.base64) return info.url;
          return info.base64.startsWith("data:") ? info.base64 : `data:audio/mpeg;base64,${info.base64}`;
        },
        isAt,
        settings,
        selfId,
        logger,
      );

      if (unified.length === 0) {
        logger.debug("没有可解析的消息内容，跳过当前输入", { event: "message.empty" });
        return;
      }

      const message: PendingMessage = {
        userId: String(event.user_id),
        unifiedMessages: unified,
        nickname: event.sender.nickname,
        date: eventTime,
        isAt,
      };
      const sessionId =
        event.message_type === "group" ? `onebot:group:${event.group_id}` : `onebot:private:${event.user_id}`;
      const context: ChannelReplyContext = {
        platform: "onebot",
        conversationType: event.message_type,
        selfId,
        reply: async (parts) => await replyOneBot(ctx, parts, dispatch.replyMedia, logger, controller?.signal),
        sendFile: async (filePath, fileName, signal) =>
          await sendOneBotFile(ctx.client, event, filePath, fileName, signal),
        setTyping: async () => await ctx.setTyping(),
      };
      if (generation !== current || stopping) return;
      dispatch.getBot(sessionId).enqueue(message, context);
    } catch {
      logger.error("消息解析或入队失败", { event: "message.failed" });
    }
  }

  async function start() {
    stop();
    const current = generation;
    const abort = new AbortController();
    controller = abort;
    stopping = false;
    const signal = abort.signal;
    updateStatus({ status: "starting", webui_url: undefined, error: undefined });
    const settings = options.getConfig();

    try {
      signal.throwIfAborted();
      const opening = openSnowLumaConnection(settings, {
        snowlumaDir: options.snowlumaDir,
        runtimeDir: options.runtimeDir,
        ...(settings.snowluma_repo ? { repo: settings.snowluma_repo } : {}),
        logger,
        onWebUiReady: (webui_url) => {
          if (generation === current) updateStatus({ ...runtime, webui_url });
        },
        signal,
      });
      connection = await opening;
      signal.throwIfAborted();
      updateStatus({ status: "connecting", webui_url: connection.webuiUrl, error: undefined });
      const bot = new OneBotClient({ url: connection.wsUrl, accessToken: connection.accessToken, reconnect: true });
      client = bot;
      let ready = false;
      let offline = false;
      const connectedStatus = settings.mode === "external" ? "external" : "ready";
      bot.onOpen(() => {
        if (generation !== current || stopping || !ready) return;
        updateStatus({ status: offline ? "offline" : connectedStatus, error: undefined });
      });
      bot.onClose(() => {
        if (generation !== current || stopping) return;
        updateStatus({ status: offline ? "offline" : "connecting", error: undefined });
      });
      bot.onNotice("bot_offline", () => {
        if (generation !== current || stopping) return;
        offline = true;
        updateStatus({ status: "offline", error: undefined });
        logger.warn("OneBot QQ 账号已下线", { event: "gateway.offline" });
      });
      if (connection.exited) {
        void connection.exited
          .then(() => {
            if (generation !== current || stopping) return;
            updateStatus({ status: "failed", error: "SnowLuma 工作进程已退出，请检查其日志后重启" });
            return stop();
          })
          .catch(() => {});
      }
      await waitWithSignal(bot.connect(), signal);
      signal.throwIfAborted();
      const user = await waitWithSignal(bot.getLoginInfo(), signal);
      signal.throwIfAborted();
      const selfId = String(user.user_id);
      if ((connection.qqId && selfId !== connection.qqId) || (settings.qq_id && selfId !== settings.qq_id)) {
        throw new Error("OneBot 登录账号与所选 QQ 账号不一致，已停止连接");
      }
      ready = true;
      updateStatus({ status: offline ? "offline" : connectedStatus, error: undefined });
      logger.info("Bot 已连接并运行", { event: "gateway.connected", selfId, nickname: user.nickname });

      bot.onMessage((event, ctx) => {
        if (generation !== current || stopping) return;
        return handle(current, event, ctx, selfId);
      });
    } catch (error) {
      if (generation !== current) return;
      if (runtime.status !== "failed") {
        updateStatus({
          status: signal.aborted ? "idle" : "failed",
          error: signal.aborted ? undefined : error instanceof Error ? error.message : String(error),
        });
      }
      logger.error("OneBot 启动失败", {
        event: "gateway.connect.failed",
        reason: error instanceof Error ? error.message : String(error),
      });
      await teardown(current);
    }
  }

  async function teardown(current: number) {
    try {
      client?.close();
    } finally {
      const owned = connection;
      connection = undefined;
      await owned?.stop();
    }
    // 停止流程的收尾不得覆盖新一轮启动写入的状态。
    if (generation === current && runtime.status !== "failed") {
      updateStatus({ status: "idle", webui_url: undefined, error: undefined });
    }
  }

  function stop() {
    generation++;
    stopping = true;
    controller?.abort();
    controller = undefined;
    if (!client && !connection) return;
    const current = generation;
    // teardown 同步读取当前连接再逐步清理；先调用再清空引用，避免读到 undefined。
    const closing = teardown(current);
    client = undefined;
    void closing.catch((error) => {
      logger.error("停止 OneBot 渠道失败", { event: "gateway.stop.failed", reason: String(error) });
    });
    logger.info("OneBot 渠道已断开", { event: "gateway.stopped" });
  }

  return { start, stop };
}
