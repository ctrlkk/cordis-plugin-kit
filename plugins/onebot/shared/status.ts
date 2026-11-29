/** 渠道运行状态；external 与 builtin 共用，builtin 含 SnowLuma 生命周期。 */
export type OneBotRuntimeStatus = "idle" | "starting" | "connecting" | "external" | "ready" | "offline" | "failed";

export interface OneBotRuntime {
  status: OneBotRuntimeStatus;
  /** SnowLuma 管理页面地址（仅 builtin 模式）。 */
  webui_url?: string;
  error?: string;
}

/** 对外可见的配置视图，不包含令牌。 */
export interface OneBotPublicConfig {
  enabled: boolean;
  mode: "builtin" | "external";
  /** 内置模式的发行包仓库（已规范化为 GitHub 完整链接）。 */
  snowluma_repo: string;
  /** 当前内置的 SnowLuma 发行版本，用于展示协议文档链接。 */
  snowluma_version: string;
  accept_agreement: boolean;
  ws_url: string;
  has_token: boolean;
  qq_mode: "launch" | "account" | null;
  qq_id: string | null;
  wake_keywords: string[];
  groups: { mode: "whitelist" | "blacklist"; ids: string[] };
  private_chats: { mode: "whitelist" | "blacklist"; ids: string[] };
  group_members: { mode: "whitelist" | "blacklist"; ids: string[] };
  admins: string[];
  receive_image: boolean;
  receive_video: boolean;
  receive_audio: boolean;
}

export interface OneBotDispatchState {
  /** 是否已绑定到消息调度服务。 */
  connected: boolean;
  /** 调度器当前接入的 Agent 名称。 */
  agent: string | null;
}

export interface OneBotSnapshot extends OneBotPublicConfig {
  runtime: OneBotRuntime;
  dispatch: OneBotDispatchState;
}

/** 保存配置时的请求体；token 留空表示沿用已保存的值（连接目标不变时）。 */
export interface OneBotConfigInput {
  enabled: boolean;
  mode: "builtin" | "external";
  snowluma_repo?: string;
  accept_agreement: boolean;
  ws_url: string;
  token?: string;
  qq_mode?: "launch" | "account" | null;
  qq_id?: string | null;
  wake_keywords: string[];
  groups: { mode: "whitelist" | "blacklist"; ids: string[] };
  private_chats: { mode: "whitelist" | "blacklist"; ids: string[] };
  group_members: { mode: "whitelist" | "blacklist"; ids: string[] };
  admins: string[];
  receive_image: boolean;
  receive_video: boolean;
  receive_audio: boolean;
}
