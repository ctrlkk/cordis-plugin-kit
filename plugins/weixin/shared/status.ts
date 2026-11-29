/** 渠道运行状态；扫码流程比 QQ Bot 多 scanned 与 waiting_verify_code 两步。 */
export type WeixinRuntimeStatus = "idle" | "waiting_qr" | "scanned" | "waiting_verify_code" | "ready" | "failed";

export interface WeixinRuntime {
  status: WeixinRuntimeStatus;
  qrcode_content?: string;
  error?: string;
}

/** 对外可见的配置视图，不包含令牌。 */
export interface WeixinPublicConfig {
  enabled: boolean;
  account_id: string;
  has_token: boolean;
  admins: string[];
}

export interface WeixinDispatchState {
  /** 是否已绑定到消息调度服务。 */
  connected: boolean;
  /** 调度器当前接入的 Agent 名称。 */
  agent: string | null;
}

export interface WeixinSnapshot extends WeixinPublicConfig {
  runtime: WeixinRuntime;
  dispatch: WeixinDispatchState;
}

/** 保存配置时的请求体；token 留空表示沿用已保存的值（account_id 不变时）。 */
export interface WeixinConfigInput {
  enabled: boolean;
  account_id: string;
  token?: string;
  admins: string[];
}
