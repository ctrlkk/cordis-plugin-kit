import type { Bot } from "message-contract";
import type { ReplyMedia } from "message-kit";

/** 调度服务接入后渠道可用的能力：会话入口与回复媒体出口。 */
export interface DispatchAttachment {
  getBot(sessionId: string): Bot;
  replyMedia: ReplyMedia;
  /** 当前注册的 Agent 名称；未注册时为 null。 */
  readonly agentName: string | null;
}
