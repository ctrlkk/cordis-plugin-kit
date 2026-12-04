// biome-ignore lint/correctness/noUnusedImports: Required for the Cordis module augmentation below.
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "./agent.ts";
import type { ChannelReplyContext } from "./channel.ts";
import type { PendingMessage } from "./message.ts";
import type { ChannelPart } from "./parts.ts";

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
 * 渠道、调度器与 Agent 共用的工作区，由调度器插件创建并通过 Cordis 服务暴露。
 */
export interface Workspace {
  /** 工作区根目录，同时是 Agent 的工作目录。 */
  readonly root: string;
  /** 入站与出站媒体的缓存目录。 */
  readonly cacheDir: string;
  /** 将网络媒体限量下载到缓存；并发调用由实现方按 URL 去重。 */
  downloadToCache(url: string, options?: CacheDownloadOptions): Promise<CacheDownloadResult>;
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

/** 快照型上下文：追加到消息尾部，同 type 内容不变则不重发，以最新一份为准。 */
export interface AgentContextSnapshot {
  /** 全局唯一的消息类型标识，如 "long_term_memory"。 */
  type: string;
  content: string;
}

/** 能力在模型输出中的行内语法。 */
export interface ReplySyntax<T> {
  /** 锚定在当前位置（以 ^ 开头）的匹配。 */
  pattern: RegExp;
  /** 从 src 起下一个可能匹配的下标，没有时返回 -1。 */
  start?(src: string): number;
  /** 返回 undefined 表示放弃本次匹配。 */
  toData(match: RegExpMatchArray): T | undefined;
}

/** Agent 能力：一个插件向 Agent 贡献的全部扩展点，按需实现。 */
export interface AgentCapability<T = unknown> {
  /** 唯一名，同时是稳定排序键和能力片段的归属标识。 */
  readonly name: string;
  /** 每轮刷新的系统段落；宿主 diff 后以中途系统消息补丁注入。 */
  sections?(): Promise<Record<string, string>>;
  /** 每轮读取的快照；返回 undefined 表示本轮无贡献。 */
  snapshot?(): Promise<AgentContextSnapshot | undefined>;
  /** 模型输出中属于本能力的行内语法。 */
  syntax?: ReplySyntax<T>;
  /** 本能力的片段独占一条消息，不与相邻文字合并。 */
  readonly standalone?: boolean;
  /** 发送前把能力片段解析为渠道原语；返回 undefined 时按 raw 原文发送。 */
  resolve?(data: T, raw: string): Promise<ChannelPart[] | undefined>;
}

/** Agent 能力注册表；由核心调度插件提供，Agent 插件与调度共同消费。 */
export interface AgentCapabilities {
  /** 注册能力；name 重复时抛错。返回的函数用于注销。 */
  register(capability: AgentCapability): () => void;
  /** 当前已注册能力的快照。 */
  list(): AgentCapability[];
}

/**
 * 插件向 Agent 贡献的工具；结构上兼容 Pi 的 ToolDefinition，
 * 由 Agent 插件在创建会话时直接交给模型运行时。
 */
export interface AgentTool {
  /** 全局唯一的工具名，模型用它发起调用。 */
  readonly name: string;
  /** 执行一次工具调用；参数与返回值由 Agent 插件与具体工具约定。 */
  execute(...args: unknown[]): unknown;
}

/** Agent 工具注册表；由核心调度插件提供，Agent 插件与工具类插件共同消费。 */
export interface AgentTools {
  /** 注册工具；name 重复时抛错。返回的函数用于注销。 */
  register(tool: AgentTool): () => void;
  /** 当前已注册工具的快照。 */
  list(): AgentTool[];
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    workspace: Workspace;
    messageDispatch: MessageDispatch;
    agentCapabilities: AgentCapabilities;
    agentTools: AgentTools;
  }
}
