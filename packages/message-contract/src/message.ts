/** 渠道无关的入站消息；渠道适配器把各家协议统一成这组形态。 */
export type UnifiedInboundMessage =
  | { type: "text"; text: string }
  | { type: "at"; data: { userId: string; nickname: string } }
  | { type: "image"; data: { url: string } }
  | { type: "video"; data: { url: string } }
  | { type: "audio"; data: { url: string } }
  | { type: "json"; data: { json: string } }
  | {
      type: "reply";
      // 引用消息未必提供原作者 ID；有 ID 时使用渠道原始用户 ID。
      data:
        | { userId?: never; nickname?: string; segments: UnifiedInboundMessage[] }
        | { userId: string; nickname: string; segments: UnifiedInboundMessage[] };
    };

export type MediaKind = "image" | "video" | "audio";

export type MediaMap = Map<string, { kind: MediaKind; path: string }>;

/** 渠道入队给调度器的消息，尚不包含 Agent 输入所需的媒体本地路径。 */
export interface PendingMessage {
  /** 渠道原始用户 ID */
  userId: string;
  unifiedMessages: UnifiedInboundMessage[];
  nickname: string;
  date: Date;
  /** 是否触发回复；普通群聊消息只作为上下文积压。 */
  isAt: boolean;
  /**
   * 资源下载 Promise。允许根据会话配置延迟创建；创建后立即启动下载，
   * 同一消息复用下载结果，并发消息按媒体类型和 URL 共享下载，不自动转述。
   */
  resourcesPromise?: Promise<MediaMap>;
}
