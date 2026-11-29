import { basename } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { Bot, ChannelReplyContext, PendingMessage, UnifiedInboundMessage } from "message-contract";
import {
  handleCommand,
  INLINE_MEDIA_LIMIT,
  type PlainReplyPart,
  replyWithSeparateMedia,
  type ReplyMedia,
} from "message-kit";
import {
  QQBotClient,
  type QQBotClientOptions,
  type QQBotCredentials,
  type QQBotInboundMessage,
  type QQBotQrCredentials,
  startQQBotQrLogin,
} from "qqbot";
import type { QQBotConfig } from "./config.ts";
import type { QQBotRuntime } from "../../shared/status.ts";

/** 调度服务接入后渠道可用的能力：会话入口与回复媒体出口。 */
export interface DispatchAttachment {
  getBot(sessionId: string): Bot;
  replyMedia: ReplyMedia;
  /** 当前注册的 Agent 名称；未注册时为 null。 */
  readonly agentName: string | null;
}

export interface QQBotChannelOptions {
  /** 实时读取配置，管理员等改动无需重启渠道。 */
  getConfig(): QQBotConfig;
  /** 扫码成功后保存凭证。 */
  saveCredentials(credentials: QQBotQrCredentials): void;
  onStatus(runtime: QQBotRuntime): void;
  /** 调度服务可用时返回其入口；缺失时消息被丢弃并记录日志。 */
  getDispatch(): DispatchAttachment | undefined;
  logger: Logger;
  /** 替换网络实现，仅用于测试。 */
  clientOptions?: QQBotClientOptions;
}

function toUnifiedMessages(inbound: QQBotInboundMessage): UnifiedInboundMessage[] {
  const messages: UnifiedInboundMessage[] = [];
  if (inbound.content.trim()) messages.push({ type: "text", text: inbound.content });
  for (const attachment of inbound.attachments) {
    if (attachment.content_type?.startsWith("image/") && attachment.url) {
      messages.push({ type: "image", data: { url: attachment.url } });
    }
  }
  return messages;
}

async function sendPart(
  client: QQBotClient,
  inbound: QQBotInboundMessage,
  replyMedia: ReplyMedia,
  part: PlainReplyPart,
) {
  if (typeof part === "string") return await client.reply(inbound, part);
  if (part.type === "file") {
    return await client.sendFile(inbound.replyTarget, part.filePath, part.fileName || basename(part.filePath));
  }

  const media = await replyMedia.openMedia(part);
  if (!media) return await client.reply(inbound, part.raw);
  if (part.type !== "sticker" && media.file.size > INLINE_MEDIA_LIMIT) {
    return await client.sendFile(inbound.replyTarget, media.filePath, media.fileName);
  }
  if (part.type === "video") return await client.reply(inbound, part.raw);

  const url = await replyMedia.readDataUrl(media.file);
  return url ? await client.sendImage(inbound.replyTarget, url) : await client.reply(inbound, part.raw);
}

/**
 * QQ 官方机器人渠道：扫码或凭配置连接 Gateway，把入站消息转交给消息调度，并把回复片段发回原会话。
 * start 可重复调用；新的启动会取代仍在等待扫码或连接中的上一次启动。
 */
export function createQQBotChannel(options: QQBotChannelOptions) {
  const { logger, onStatus } = options;
  let client: QQBotClient | undefined;
  let cancelLogin: (() => void) | undefined;
  let generation = 0;

  /** 等待用户扫码授权；渠道被停用或重新启动时以 cancelled 结束，不算失败。 */
  function loginWithQr(current: number) {
    return new Promise<QQBotQrCredentials>((resolve, reject) => {
      cancelLogin = startQQBotQrLogin(
        {
          onQrUrl(url) {
            if (current !== generation) return;
            logger.info("请使用 QQ 扫描此二维码链接", { event: "binding.qr", url });
            onStatus({ status: "waiting_qr", qrcode_content: url, error: undefined });
          },
          onExpired() {
            if (current !== generation) return;
            logger.info("QQ Bot 二维码已过期，正在生成新的二维码", { event: "binding.expired" });
          },
          onSuccess(credentials) {
            if (current !== generation) return;
            cancelLogin = undefined;
            onStatus({ status: "connecting", qrcode_content: undefined, error: undefined });
            resolve(credentials);
          },
          onError(error) {
            cancelLogin = undefined;
            if (current !== generation) return reject(new Error("QQ Bot 扫码授权已取消"));
            onStatus({ status: "failed", qrcode_content: undefined, error: error.message });
            reject(error);
          },
        },
        {
          ...(options.clientOptions?.fetch ? { fetch: options.clientOptions.fetch } : {}),
        },
      );
    });
  }

  async function handle(client: QQBotClient, inbound: QQBotInboundMessage, appId: string) {
    try {
      const unifiedMessages = toUnifiedMessages(inbound);
      if (unifiedMessages.length === 0) return;

      const sessionId =
        inbound.kind === "group" ? `qqbot:group:${inbound.replyTarget.targetId}` : `qqbot:private:${inbound.senderId}`;
      const messageDate = inbound.timestamp ? new Date(inbound.timestamp) : new Date();
      const { admins } = options.getConfig();
      if (
        await handleCommand({
          rawText: inbound.content.trim(),
          isAdmin: admins.includes(inbound.senderId),
          latency: Date.now() - messageDate.getTime(),
          reply: async (message) => await client.reply(inbound, message),
        })
      ) {
        return;
      }

      const dispatch = options.getDispatch();
      if (!dispatch) {
        logger.warn("消息未入队：未接入消息调度", { event: "message.dropped", messageId: inbound.messageId });
        return;
      }

      const message: PendingMessage = {
        userId: inbound.senderId,
        unifiedMessages,
        nickname: inbound.senderName ?? "",
        date: messageDate,
        isAt: true,
      };
      const context: ChannelReplyContext = {
        platform: "qqbot",
        conversationType: inbound.kind === "group" ? "group" : "private",
        selfId: appId,
        reply: async (parts) =>
          await replyWithSeparateMedia(parts, (part) => sendPart(client, inbound, dispatch.replyMedia, part)),
        sendFile: async (filePath, fileName, signal) =>
          await client.sendFile(inbound.replyTarget, filePath, fileName, signal),
        setTyping: async () => {
          try {
            return await client.setTyping(inbound);
          } catch (error) {
            logger.debug("设置 QQ Bot 输入状态失败", { event: "typing.failed", messageId: inbound.messageId });
            return () => {};
          }
        },
      };
      dispatch.getBot(sessionId).enqueue(message, context);
    } catch (error) {
      logger.error("QQ Bot 消息解析或入队失败", { event: "message.failed", messageId: inbound.messageId });
    }
  }

  async function start() {
    stop();
    const current = generation;
    const { app_id: appId, app_secret: appSecret } = options.getConfig();
    const configuredCredentials = appId && appSecret ? { appId, appSecret } : null;
    if (configuredCredentials) onStatus({ status: "connecting" });

    let credentials: QQBotCredentials;
    if (configuredCredentials) {
      credentials = configuredCredentials;
    } else {
      try {
        credentials = await loginWithQr(current);
      } catch (error) {
        if (current !== generation) return;
        // loginWithQr 已把失败原因写入状态；这里只记录日志。
        logger.error("QQ Bot 扫码登录失败", {
          event: "binding.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (current !== generation) return;
      try {
        options.saveCredentials(credentials);
      } catch {
        const message = "QQ Bot 凭证保存失败，请检查插件数据目录后重试。";
        onStatus({ status: "failed", qrcode_content: undefined, error: message });
        logger.error(message, { event: "binding.save.failed" });
        return;
      }
      logger.info("QQ Bot 凭证已写入配置", { event: "binding.completed", appId: credentials.appId });
    }

    const next = new QQBotClient(credentials, options.clientOptions);
    client = next;
    next.onReady(() => {
      if (client !== next) return;
      onStatus({ status: "ready", qrcode_content: undefined, error: undefined });
      logger.info("QQ Bot 已连接", { event: "gateway.connected", appId: credentials.appId });
    });
    next.onError((error) => {
      if (client !== next) return;
      onStatus({ status: "failed", error: error instanceof Error ? error.message : String(error) });
      logger.error("QQ Bot 异常", { event: "gateway.error" });
    });
    next.onClose(({ code, reason }) => {
      if (client !== next) return;
      onStatus({ status: "connecting" });
      logger.warn("QQ Bot 连接关闭", { event: "gateway.closed", code, reason });
    });
    next.onMessage((inbound) => {
      if (client !== next) return;
      return handle(next, inbound, credentials.appId);
    });
    try {
      await next.connect();
    } catch (error) {
      if (client !== next) return;
      const message = error instanceof Error ? error.message : String(error);
      onStatus({ status: "failed", error: message });
      logger.error("QQ Bot 连接失败", { event: "gateway.connect.failed", reason: message });
    }
  }

  function stop() {
    generation++;
    cancelLogin?.();
    cancelLogin = undefined;
    const current = client;
    client = undefined;
    if (current) {
      current.close();
      logger.info("QQ Bot 已断开", { event: "gateway.stopped" });
    }
  }

  return { start, stop };
}
