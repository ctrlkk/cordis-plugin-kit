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

export function createGateway(getDispatch: () => MessageDispatch | undefined) {
  let close: (() => void) | undefined;
  let connection: ConnectionStatus = { state: "disabled" };
  let messages: MessagePreview[] = [];

  function stop() {
    close?.();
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

    const reportError = (error: unknown) => {
      if (signal.aborted || client.isConnected) return;
      if (client.isReconnecting) {
        connection = { state: "reconnecting" };
      } else {
        const message = error instanceof QQBotApiError
          ? `QQ 平台请求失败（HTTP ${error.status}），请检查凭证和平台权限。`
          : "无法连接 QQ Bot，请检查网络后重试。";
        connection = { state: "error", message };
      }
    };
    const unsubscribe = [
      client.onReady(() => {
        connection = { state: "connected" };
      }),
      client.onClose(({ code, willReconnect }) => {
        connection = willReconnect
          ? { state: "reconnecting" }
          : { state: "error", message: `QQ Gateway 已关闭（${code}）。` };
      }),
      client.onError(reportError),
      client.onMessage((inbound) => {
        const message = normalize(credentials.appId, inbound);
        if (!message.parts.length) return;
        if (messages.some(({ id, sessionId }) => id === message.id && sessionId === message.sessionId)) return;
        const outcome = getDispatch()?.submit(message, {
          signal,
          async sendText(text, replySignal) {
            await client.sendText(inbound.replyTarget, text, replySignal);
          },
        }) ?? "no-dispatch";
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
