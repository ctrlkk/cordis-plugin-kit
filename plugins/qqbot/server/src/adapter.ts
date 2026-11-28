import type { InboundMessage, MessageDispatch } from "@fatfish/message-dispatch";
import { QQBotApiError, QQBotClient, type QQBotInboundMessage } from "@fatfish/qqbot";
import type { QQBotConfigInput, QQBotMessagePreview, QQBotSnapshot } from "../../shared/types.ts";

const MESSAGE_LIMIT = 20;

function toInboundMessage(message: QQBotInboundMessage): InboundMessage {
  const sessionId = message.kind === "group"
    ? `qqbot:group:${message.replyTarget.targetId}`
    : `qqbot:private:${message.senderId}`;
  return {
    id: message.messageId,
    channel: "qqbot",
    sessionId,
    conversationType: message.kind === "group" ? "group" : "private",
    senderId: message.senderId,
    senderName: message.senderName,
    receivedAt: new Date().toISOString(),
    text: message.content,
    attachments: message.attachments.map((attachment) => ({
      url: attachment.url,
      name: attachment.filename,
      contentType: attachment.content_type,
      size: attachment.size,
      width: attachment.width,
      height: attachment.height,
    })),
    triggersReply: true,
  };
}

export function createQQBotAdapter() {
  let disconnect: (() => void) | undefined;
  let status: QQBotSnapshot["status"] = "disabled";
  let error: string | undefined;
  let messages: QQBotMessagePreview[] = [];
  let dispatch: MessageDispatch | undefined;

  function stop() {
    disconnect?.();
    disconnect = undefined;
    status = "disabled";
    error = undefined;
    messages = [];
  }

  function configure(config: QQBotConfigInput) {
    stop();
    if (!config.enabled) return;

    const controller = new AbortController();
    const { signal } = controller;
    const client = new QQBotClient(
      { appId: config.appId, appSecret: config.clientSecret },
      { signal, userAgent: "FatFish/1.0" },
    );
    status = "connecting";
    const reportFailure = (cause: unknown) => {
      if (signal.aborted || client.isConnected) return;
      status = client.isReconnecting ? "reconnecting" : "error";
      error = cause instanceof QQBotApiError ? cause.message : "QQ Bot 连接失败，请检查凭证和网络。";
    };
    const unsubscribe = [
      client.onReady(() => {
        status = "connected";
        error = undefined;
      }),
      client.onError(reportFailure),
      client.onClose(({ code, willReconnect }) => {
        status = willReconnect ? "reconnecting" : "error";
        error = `QQ Bot Gateway 已关闭（${code}）。`;
      }),
      client.onMessage((message) => {
        const inbound = toInboundMessage(message);
        const preview: QQBotMessagePreview = {
          id: inbound.id,
          sessionId: inbound.sessionId,
          content: inbound.text.slice(0, 2000),
          attachments: inbound.attachments.length,
          receivedAt: inbound.receivedAt,
        };
        const previous = messages.filter((item) => item.id !== preview.id || item.sessionId !== preview.sessionId);
        messages = [preview, ...previous].slice(0, MESSAGE_LIMIT);
        if (inbound.text.trim() || inbound.attachments.length) {
          const target = message.replyTarget;
          dispatch?.enqueue(inbound, {
            signal,
            async reply(text, replySignal) {
              await client.sendText(target, text, replySignal);
            },
          });
        }
      }),
    ];
    disconnect = () => {
      controller.abort();
      for (const remove of unsubscribe) remove();
      client.close();
    };
    void client.connect().catch(reportFailure);
  }

  return {
    configure,
    stop,
    attachDispatcher(next: MessageDispatch) {
      dispatch = next;
      return () => {
        if (dispatch === next) dispatch = undefined;
      };
    },
    snapshot() {
      const dispatchStatus: QQBotSnapshot["dispatchStatus"] = !dispatch
        ? "detached"
        : dispatch.runnerAvailable ? "ready" : "waiting-agent";
      return { status, error, messages, dispatchStatus };
    },
  };
}
