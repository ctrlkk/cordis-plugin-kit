import { QQBotApiError, QQBotClient, type QQBotInboundMessage } from "@fatfish/qqbot";
import type { QQBotConfigInput, QQBotMessagePreview, QQBotSnapshot } from "../../shared/types.ts";

const MESSAGE_LIMIT = 20;

function toMessagePreview(message: QQBotInboundMessage): QQBotMessagePreview {
  const sessionId = message.kind === "group"
    ? `qqbot:group:${message.replyTarget.targetId}`
    : `qqbot:private:${message.senderId}`;
  return {
    id: message.messageId,
    sessionId,
    content: message.content.slice(0, 2000),
    attachments: message.attachments.length,
    receivedAt: new Date().toISOString(),
  };
}

export function createQQBotAdapter() {
  let disconnect: (() => void) | undefined;
  let status: QQBotSnapshot["status"] = "disabled";
  let error: string | undefined;
  let messages: QQBotMessagePreview[] = [];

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
        const preview = toMessagePreview(message);
        const previous = messages.filter((item) => item.id !== preview.id || item.sessionId !== preview.sessionId);
        messages = [preview, ...previous].slice(0, MESSAGE_LIMIT);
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
    snapshot: () => ({ status, error, messages }),
  };
}
