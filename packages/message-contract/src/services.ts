import type { Context } from "@deepseek-ai/cordis";
import type { ChannelReplyContext } from "./channel.ts";
import type { Agent } from "./agent.ts";
import type { PendingMessage } from "./message.ts";

export interface CacheDownloadOptions {
  limit?: number;
  fallbackExt?: string;
  headers?: RequestInit["headers"];
  signal?: AbortSignal;
}

export interface CacheDownloadResult {
  /** 统一使用正斜杠的真实绝对路径。 */
  realPath: string;
  fileName: string;
}

/**
 * 渠道、调度器与 Agent 共用的工作区：媒体缓存、贴纸库等都在这里。
 * 由调度器插件创建并通过 Cordis 服务暴露，其他插件只经由服务访问，不自行拼接路径。
 */
export interface Workspace {
  /** 工作区根目录，同时是 Agent 的工作目录。 */
  readonly root: string;
  /** 入站与出站媒体的缓存目录。 */
  readonly cacheDir: string;
  /** 贴纸库目录。 */
  readonly stickersDir: string;
  /** 将网络媒体限量下载到缓存；并发调用由实现方按 URL 去重。 */
  downloadToCache(url: string, options?: CacheDownloadOptions): Promise<CacheDownloadResult>;
  /** 按名称查找贴纸图片路径；不存在时返回 undefined。 */
  resolveStickerPath(name: string): Promise<string | undefined>;
}

/** 绑定到单个会话的消息入口。 */
export interface Bot {
  enqueue(message: PendingMessage, ctx: ChannelReplyContext): void;
}

/** 核心消息调度对外的服务：渠道取会话入口，Agent 模块注册实现。 */
export interface MessageDispatch {
  /** 返回会话对应的消息入口，首次访问时创建。 */
  getBot(sessionId: string): Bot;
  /** 注册 Agent；同一时刻只允许一个 Agent，返回的函数用于注销。 */
  registerAgent(agent: Agent): () => void;
  /** 当前接入的 Agent 名称，未接入时为 null。 */
  readonly agentName: string | null;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    workspace: Workspace;
    messageDispatch: MessageDispatch;
  }
}
