export const MESSAGE_DISPATCH_SERVICE = "messageDispatch";

export interface MessageAttachment {
  url?: string;
  name?: string;
  contentType?: string;
  size?: number;
  width?: number;
  height?: number;
}

export interface InboundMessage {
  id: string;
  channel: string;
  sessionId: string;
  conversationType: "private" | "group";
  senderId: string;
  senderName?: string;
  receivedAt: string;
  text: string;
  attachments: readonly MessageAttachment[];
  triggersReply: boolean;
}

export interface MessageDelivery {
  signal: AbortSignal;
  reply(text: string, signal: AbortSignal): Promise<void>;
}

export interface AgentTurn {
  messages: readonly InboundMessage[];
  signal: AbortSignal;
  reply(text: string): Promise<void>;
}

export type AgentRunner = (turn: AgentTurn) => Promise<void>;
export type EnqueueResult = "accepted" | "unavailable";

export interface MessageDispatch {
  readonly runnerAvailable: boolean;
  enqueue(message: InboundMessage, delivery: MessageDelivery): EnqueueResult;
  registerRunner(runner: AgentRunner): () => void;
}

export interface DispatchSettings {
  maxQueue: number;
  debounceMs: number;
}

export interface DispatchSnapshot {
  settings: DispatchSettings;
  runnerAvailable: boolean;
  queuedMessages: number;
  queuedSessions: number;
  runningSessions: number;
  failedTurns: number;
}
