export type MessagePart =
  | { type: "text"; text: string }
  | { type: "attachment"; url: string; contentType?: string; name?: string };

export interface IncomingMessage {
  id: string;
  channel: string;
  /** 渠道提供的稳定会话标识，包含渠道和账号命名空间。 */
  sessionId: string;
  conversationType: "private" | "group";
  sender: { id: string; name?: string };
  receivedAt: string;
  parts: readonly MessagePart[];
  triggersReply: boolean;
}

export interface ReplyRoute {
  /** 渠道停用或切换账号时中止，已排队的消息也会撤回。 */
  signal: AbortSignal;
  sendText(text: string, signal: AbortSignal): Promise<void>;
}

export interface AgentTurn {
  turnId: string;
  sessionId: string;
  messages: readonly IncomingMessage[];
  signal: AbortSignal;
  reply(text: string): Promise<void>;
}

/** Runner 应在 signal 中止时结束执行，并等待自己发起的回复完成。 */
export type AgentRunner = (turn: AgentTurn) => Promise<void>;

export interface MessageDispatch {
  readonly runnerName: string | null;
  submit(message: IncomingMessage, route: ReplyRoute): "queued" | "no-runner" | "cancelled";
  registerRunner(name: string, run: AgentRunner): () => void;
}
