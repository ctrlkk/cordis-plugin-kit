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
  loginWithQr,
  WeixinClient,
  type WeixinClientOptions,
  type WeixinCredentials,
  type WeixinInboundMessage,
  type WeixinInboundSegment,
  type WeixinSyncBufferStore,
} from "weixin";
import type { WeixinConfig } from "./config.ts";
import type { WeixinRuntime } from "../../shared/status.ts";

/** 调度服务接入后渠道可用的能力：会话入口与回复媒体出口。 */
export interface DispatchAttachment {
  getBot(sessionId: string): Bot;
  replyMedia: ReplyMedia;
  /** 当前注册的 Agent 名称；未注册时为 null。 */
  readonly agentName: string | null;
}

export interface WeixinChannelOptions {
  /** 实时读取配置，管理员等改动无需重启渠道。 */
  getConfig(): WeixinConfig;
  /** 扫码成功后保存凭证。 */
  saveCredentials(credentials: WeixinCredentials): void;
  onStatus(runtime: WeixinRuntime): void;
  /** 调度服务可用时返回其入口；缺失时消息被丢弃并记录日志。 */
  getDispatch(): DispatchAttachment | undefined;
  /** 按账号创建长轮询游标存储；游标落盘后重启不重复消费旧消息。 */
  createSyncBufferStore(accountId: string): WeixinSyncBufferStore;
  logger: Logger;
  /** 替换客户端行为，仅用于测试。 */
  clientOptions?: WeixinClientOptions;
}

function toUnifiedSegments(segments: WeixinInboundSegment[]): UnifiedInboundMessage[] {
  return segments.flatMap((segment): UnifiedInboundMessage[] => {
    if (segment.type === "text") return [{ type: "text", text: segment.text }];
    if (segment.type === "image" || segment.type === "video") return [segment];
    return [
      {
        type: "reply",
        data: {
          nickname: segment.data.title,
          segments: toUnifiedSegments(segment.data.segments),
        },
      },
    ];
  });
}

async function sendPart(
  client: WeixinClient,
  message: WeixinInboundMessage["message"],
  replyMedia: ReplyMedia,
  part: PlainReplyPart,
) {
  if (typeof part === "string") return await client.reply(message, part);
  if (part.type === "file") {
    return await client.sendFile(message, part.filePath, part.fileName || basename(part.filePath));
  }

  const media = await replyMedia.openMedia(part);
  if (!media) return await client.reply(message, part.raw);
  if (part.type !== "sticker" && media.file.size > INLINE_MEDIA_LIMIT) {
    return await client.sendFile(message, media.filePath, media.fileName);
  }
  if (part.type === "video") return await client.reply(message, part.raw);

  const url = await replyMedia.readDataUrl(media.file);
  return await client.reply(message, url ? { type: "image", url } : part.raw);
}

/**
 * 微信 iLink Bot 渠道：扫码（可含验证码）或凭配置凭证启动长轮询，把入站消息转交给消息调度，
 * 并把回复片段发回原会话。start 可重复调用；新的启动会取代仍在进行中的上一次登录或轮询。
 */
export function createWeixinChannel(options: WeixinChannelOptions) {
  const { logger, onStatus } = options;
  let client: WeixinClient | undefined;
  let generation = 0;
  /** 登录流程要求输入验证码时挂起的等待者；submitVerifyCode 注入用户输入。 */
  let verifyWaiter: { current: number; resolve(code: string): void; reject(error: unknown): void } | undefined;

  /** 等待用户在页面提交微信验证码；渠道被停用时以取消结束，不算失败。 */
  function waitForVerifyCode(current: number) {
    return new Promise<string>((resolve, reject) => {
      verifyWaiter = {
        current,
        resolve: (code) => {
          verifyWaiter = undefined;
          resolve(code);
        },
        reject: (error) => {
          verifyWaiter = undefined;
          reject(error);
        },
      };
    });
  }

  /** 页面提交的验证码交给挂起中的登录流程；没有等待时返回 false。 */
  function submitVerifyCode(code: string): boolean {
    const waiter = verifyWaiter;
    if (!waiter || waiter.current !== generation) return false;
    waiter.resolve(code.trim());
    return true;
  }

  /** 等待用户扫码并确认；未通过验证码环节取消时由 8 分钟截止时间自然结束。 */
  function loginWithQrFlow(current: number) {
    return loginWithQr({
      onQrCode(content) {
        if (current !== generation) return;
        logger.info("请使用微信扫描此二维码链接", { event: "binding.qr", url: content });
        onStatus({ status: "waiting_qr", qrcode_content: content, error: undefined });
      },
      onScanned() {
        if (current !== generation) return;
        onStatus({ status: "scanned", qrcode_content: undefined, error: undefined });
      },
      onVerifyCodeRequired() {
        if (current !== generation) return;
        onStatus({ status: "waiting_verify_code", qrcode_content: undefined, error: undefined });
      },
      waitForVerifyCode: () => waitForVerifyCode(current),
    });
  }

  async function handle(client: WeixinClient, inbound: WeixinInboundMessage, accountId: string) {
    const messageId = inbound.message.message_id;
    try {
      const senderId = inbound.message.from_user_id?.trim();
      if (!senderId) return;

      const unifiedMessages = toUnifiedSegments(inbound.segments);
      if (unifiedMessages.length === 0) return;
      const rawText = unifiedMessages
        .filter((segment): segment is Extract<UnifiedInboundMessage, { type: "text" }> => segment.type === "text")
        .map((segment) => segment.text)
        .join(" ")
        .trim();

      const { admins } = options.getConfig();
      const messageDate = inbound.message.create_time_ms ? new Date(inbound.message.create_time_ms) : new Date();
      if (
        await handleCommand({
          rawText,
          isAdmin: admins.includes(senderId),
          latency: inbound.message.create_time_ms ? Date.now() - inbound.message.create_time_ms : 0,
          reply: async (message) => await client.reply(inbound.message, message),
        })
      ) {
        return;
      }

      const dispatch = options.getDispatch();
      if (!dispatch) {
        logger.warn("消息未入队：未接入消息调度", { event: "message.dropped", messageId });
        return;
      }

      const message: PendingMessage = {
        userId: senderId,
        unifiedMessages,
        nickname: "",
        date: messageDate,
        isAt: true,
      };
      const context: ChannelReplyContext = {
        platform: "weixin",
        conversationType: "private",
        selfId: accountId,
        reply: async (parts) =>
          await replyWithSeparateMedia(parts, (part) => sendPart(client, inbound.message, dispatch.replyMedia, part)),
        sendFile: async (filePath, fileName, signal) =>
          await client.sendFile(inbound.message, filePath, fileName, signal),
        setTyping: async () => await client.setTyping(inbound.message),
      };
      dispatch.getBot(`weixin:${accountId}:${senderId}`).enqueue(message, context);
    } catch {
      logger.error("微信消息解析或入队失败", { event: "message.failed", messageId });
    }
  }

  async function start() {
    stop();
    const current = generation;
    const { account_id: accountId, token } = options.getConfig();
    const configuredCredentials = accountId && token ? { accountId, token } : null;

    let credentials: WeixinCredentials;
    if (configuredCredentials) {
      credentials = configuredCredentials;
    } else {
      onStatus({ status: "waiting_qr", qrcode_content: undefined, error: undefined });
      try {
        credentials = await loginWithQrFlow(current);
      } catch (error) {
        if (current !== generation) return;
        // 登录失败原因已由状态回调写出；这里只记录日志。
        onStatus({ status: "failed", qrcode_content: undefined, error: (error as Error).message });
        logger.error("微信扫码登录失败", {
          event: "binding.failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (current !== generation) return;
      try {
        options.saveCredentials(credentials);
      } catch {
        const message = "微信凭证保存失败，请检查插件数据目录后重试。";
        onStatus({ status: "failed", qrcode_content: undefined, error: message });
        logger.error(message, { event: "binding.save.failed" });
        return;
      }
      logger.info("微信凭证已写入配置", { event: "binding.completed", accountId: credentials.accountId });
    }

    const next = new WeixinClient(credentials, options.createSyncBufferStore(credentials.accountId), {
      logger: {
        debug(message, details) {
          logger.debug(message, { event: "client", details });
        },
        info(message, details) {
          logger.info(message, { event: "client", details });
        },
        warn(message, details) {
          logger.warn(message, { event: "client", details });
        },
        error(message, details) {
          logger.error(message, { event: "client", details });
        },
      },
      ...(options.clientOptions ?? {}),
    });
    client = next;
    onStatus({ status: "ready", qrcode_content: undefined, error: undefined });
    // 长轮询循环常态驻留；stop 通过 AbortController 结束它。
    void next
      .start(async (inbound) => {
        if (client !== next) return;
        await handle(next, inbound, credentials.accountId);
      })
      .catch((error) => {
        if (client !== next) return;
        onStatus({ status: "failed", qrcode_content: undefined, error: (error as Error).message });
        logger.error("微信渠道异常退出", { event: "gateway.error" });
      });
  }

  function stop() {
    generation++;
    verifyWaiter?.reject(new Error("微信扫码授权已取消"));
    verifyWaiter = undefined;
    const current = client;
    client = undefined;
    if (current) {
      void current.stop().catch((error) => {
        logger.warn("微信渠道停止失败", { event: "gateway.stop.failed", reason: String(error) });
      });
      logger.info("微信渠道已断开", { event: "gateway.stopped" });
    }
  }

  return { start, stop, submitVerifyCode };
}
