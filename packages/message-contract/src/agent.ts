import type { ChannelReplyContext } from "./channel.ts";
import type { ReplyOutput } from "./parts.ts";

/** 已准备好交给 Agent 的一批用户消息，不包含队列调度状态。 */
export interface AgentInput {
  messages: AgentMessage[];
}

export interface AgentMessage {
  sender: { id: string; nickname: string };
  time: Date;
  content: MessageContent[];
}

export type MessageContent =
  | { type: "text"; text: string }
  | { type: "mention"; userId: string; nickname: string }
  | { type: "image" | "video" | "audio"; path?: string }
  | { type: "card"; json: string }
  | { type: "reply"; sender?: { id?: string; nickname?: string }; content: MessageContent[] };

/** Agent 一次运行的输入：结构化消息、回复出口与运行期间插入的消息。 */
export interface AgentRunInput {
  sessionId: string;
  input: AgentInput;
  onReply: (output: ReplyOutput) => Promise<void>;
  sendFile?:
    | ((filePath: string, fileName: string, signal?: AbortSignal) => Promise<unknown>)
    | undefined;
  /** 运行期间到达的新消息；没有时返回 undefined。 */
  nextPrompt: () => Promise<AgentInput | undefined>;
  /** 调度器停用时中止；Agent 应尽快结束本轮并停止回复。 */
  signal?: AbortSignal;
}

/** Agent 边界：接收结构化消息，可投递回复或读取运行期间插入的消息。 */
export interface Agent {
  /** 展示名称，用于调度面板。 */
  name?: string;
  run(input: AgentRunInput): Promise<void>;
}
