import type { Logger } from "@deepseek-ai/cordis";
import type { IncomingMessage, MessageDispatch, MessagePart } from "message-contract";
import { QQBotApiError, QQBotClient, QQBotGatewayEvent, type QQBotCredentials, type QQBotInboundMessage } from "qqbot";
import type { ConnectionStatus, MessagePreview } from "../../shared/status.ts";

function normalize(appId: string, inbound: QQBotInboundMessage): IncomingMessage {
  const conversationType = inbound.kind === "c2c" ? "private" : "group";
  const parts: MessagePart[] = [];
  if (inbound.content.trim()) parts.push({ type: "text", text: inbound.content });
  for (const attachment of inbound.attachments) {
    if (!attachment.url) continue;
    parts.push({ type: "attachment", url: attachment.url, contentType: attachment.content_type, name: attachment.filename });
  }
  const timestamp = Date.parse(inbound.timestamp ?? "");
  return {
    id: inbound.messageId,
    channel: "qqbot",
    sessionId: `qqbot:${encodeURIComponent(appId)}:${conversationType}:${encodeURIComponent(inbound.replyTarget.targetId)}`,
    conversationType,
    sender: { id: inbound.senderId, name: inbound.senderName },
    receivedAt: new Date(Number.isNaN(timestamp) ? Date.now() : timestamp).toISOString(),
    parts,
    triggersReply: inbound.kind === "c2c" || inbound.eventName === QQBotGatewayEvent.GROUP_AT_MESSAGE_CREATE,
  };
}

export function createGateway(getDispatch: () => MessageDispatch | undefined, logger: Logger) {
  let close: (() => void) | undefined;
  let connection: ConnectionStatus = { state: "disabled" };
  let messages: MessagePreview[] = [];

  function stop() {
    if (close) {
      close();
      logger.info("QQ Gateway 已断开", { event: "gateway.stopped" });
    }
    close = undefined;
    connection = { state: "disabled" };
    messages = [];
  }

  function connect(credentials: QQBotCredentials) {
    stop();
    const controller = new AbortController();
    const { signal } = controller;
    const client = new QQBotClient(credentials, { signal });
    connection = { state: "connecting" };
    logger.info("正在连接 QQ Gateway", { event: "gateway.connecting" });

    const reportError = (error: unknown) => {
      if (signal.aborted || client.isConnected) return;
      if (client.isReconnecting) {
        connection = { state: "reconnecting" };
        logger.warn("QQ Gateway 连接异常，等待重连", { event: "gateway.reconnecting" });
      } else {
        const message = error instanceof QQBotApiError
          ? `QQ 平台请求失败（HTTP ${error.status}），请检查凭证和平台权限。`
          : "无法连接 QQ Bot，请检查网络后重试。";
        connection = { state: "error", message };
        logger.error(message, {
          event: "gateway.connect.failed",
          httpStatus: error instanceof QQBotApiError ? error.status : undefined,
        });
      }
    };
    const unsubscribe = [
      client.onReady(() => {
        connection = { state: "connected" };
        logger.info("QQ Gateway 已连接", { event: "gateway.connected" });
      }),
      client.onClose(({ code, willReconnect }) => {
        connection = willReconnect
          ? { state: "reconnecting" }
          : { state: "error", message: `QQ Gateway 已关闭（${code}）。` };
        logger[willReconnect ? "warn" : "error"](
          willReconnect ? "QQ Gateway 已关闭，等待重连" : "QQ Gateway 已关闭",
          { event: "gateway.closed", closeCode: code },
        );
      }),
      client.onError(reportError),
      client.onMessage((inbound) => {
        const message = normalize(credentials.appId, inbound);
        if (!message.parts.length) return;
        if (messages.some(({ id, sessionId }) => id === message.id && sessionId === message.sessionId)) return;
        const outcome = getDispatch()?.submit(message, {
          signal,
          async sendText(text, replySignal) {
            try {
              await client.sendText(inbound.replyTarget, text, replySignal);
              logger.debug("QQ 消息已回发", { event: "reply.sent", messageId: message.id });
            } catch (error) {
              if (!replySignal.aborted) logger.error("QQ 消息回发失败", {
                event: "reply.failed",
                messageId: message.id,
                httpStatus: error instanceof QQBotApiError ? error.status : undefined,
              });
              throw error;
            }
          },
        }) ?? "no-dispatch";
        if (message.triggersReply && outcome !== "queued" && outcome !== "cancelled") {
          logger.warn(outcome === "no-dispatch" ? "消息未入队：未接入调度器" : "消息未入队：没有可用 Runner", {
            event: "message.not-queued", messageId: message.id, outcome,
          });
        }
        const preview: MessagePreview = {
          id: message.id,
          sessionId: message.sessionId,
          text: inbound.content.slice(0, 500),
          attachments: message.parts.filter(({ type }) => type === "attachment").length,
          receivedAt: message.receivedAt,
          triggersReply: message.triggersReply,
          outcome,
        };
        messages = [preview, ...messages].slice(0, 20);
      }),
    ];
    close = () => {
      controller.abort();
      for (const remove of unsubscribe) remove();
      client.close();
    };
    void client.connect().catch(reportError);
  }

  return { connect, stop, status: () => ({ connection, messages }) };
}
