/** 渠道 → 消息调度 → Agent 之间共用的契约；不依赖 Node、DOM 或 Cordis 运行时。 */
export type { Agent, AgentInput, AgentMessage, AgentRunInput, MessageContent } from "./agent.ts";
export type { ChannelReplyContext } from "./channel.ts";
export type { MediaKind, MediaMap, PendingMessage, UnifiedInboundMessage } from "./message.ts";
export type {
  AtPart,
  CapabilityPart,
  ChannelPart,
  FilePart,
  ImagePart,
  MessagePart,
  ReplyOutput,
  StickerPart,
  VideoPart,
} from "./parts.ts";
export type {
  AgentCapabilities,
  AgentCapability,
  AgentContextSnapshot,
  AgentTool,
  AgentTools,
  Bot,
  CacheDownloadOptions,
  CacheDownloadResult,
  MessageDispatch,
  ReplySyntax,
  Workspace,
} from "./services.ts";
