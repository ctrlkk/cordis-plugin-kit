import type { MessagePart } from "./parts.ts";

/** 上层消息队列使用的最小渠道能力，屏蔽 OneBot、微信与 QQ Bot 协议差异。 */
export interface ChannelReplyContext {
  platform: "onebot" | "weixin" | "qqbot";
  conversationType: "private" | "group";
  selfId: string;
  /** 同组片段尽量作为一条消息发送；必须拆分时保持组内顺序。 */
  reply(parts: readonly MessagePart[]): Promise<unknown>;
  sendFile?(filePath: string, fileName: string, signal?: AbortSignal): Promise<unknown>;
  setTyping(): Promise<() => void | Promise<void>>;
}
