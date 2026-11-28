export interface QQBotConfigView {
  enabled: boolean;
  appId: string;
  hasClientSecret: boolean;
}

export interface QQBotConfigInput {
  enabled: boolean;
  appId: string;
  clientSecret: string;
}

export interface QQBotMessagePreview {
  id: string;
  sessionId: string;
  content: string;
  attachments: number;
  receivedAt: string;
}

export type QQBotBindingStatus =
  | { status: "idle" | "creating" | "bound" | "expired" }
  | { status: "waiting"; url: string }
  | { status: "error"; error: string };

export interface QQBotSnapshot {
  config: QQBotConfigView;
  binding: QQBotBindingStatus;
  status: "disabled" | "connecting" | "connected" | "reconnecting" | "error";
  dispatchStatus: "detached" | "waiting-agent" | "ready";
  error?: string;
  messages: QQBotMessagePreview[];
}
