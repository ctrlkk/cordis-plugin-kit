/** 渠道运行状态；与 fatfish 的 ChannelSnapshot.qqbot 保持一致。 */
export type QQBotRuntimeStatus = "idle" | "waiting_qr" | "connecting" | "ready" | "failed";

export interface QQBotRuntime {
  status: QQBotRuntimeStatus;
  qrcode_content?: string;
  error?: string;
}

/** 对外可见的配置视图，不包含密钥。 */
export interface QQBotPublicConfig {
  enabled: boolean;
  app_id: string;
  has_secret: boolean;
  admins: string[];
}

export interface QQBotDispatchState {
  /** 是否已绑定到消息调度服务。 */
  connected: boolean;
  /** 调度器当前接入的 Agent 名称。 */
  agent: string | null;
}

export interface QQBotSnapshot extends QQBotPublicConfig {
  runtime: QQBotRuntime;
  dispatch: QQBotDispatchState;
}

/** 保存配置时的请求体；app_secret 留空表示沿用已保存的密钥（app_id 不变时）。 */
export interface QQBotConfigInput {
  enabled: boolean;
  app_id: string;
  app_secret?: string;
  admins: string[];
}
