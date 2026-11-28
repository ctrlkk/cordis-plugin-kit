export type ConnectionStatus =
  | { state: "disabled" | "connecting" | "connected" | "reconnecting" }
  | { state: "error"; message: string };

export type BindingStatus =
  | { state: "idle" | "starting" | "bound" }
  | { state: "waiting"; url: string }
  | { state: "error"; message: string };

export interface MessagePreview {
  id: string;
  sessionId: string;
  receivedAt: string;
  text: string;
  attachments: number;
  outcome: "queued" | "no-dispatch" | "no-runner" | "cancelled";
  triggersReply: boolean;
}

export interface QQBotStatus {
  enabled: boolean;
  appId: string;
  hasSecret: boolean;
  connection: ConnectionStatus;
  binding: BindingStatus;
  dispatch: { runnerName: string | null } | null;
  messages: MessagePreview[];
}
