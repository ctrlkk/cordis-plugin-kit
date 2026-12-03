export interface CodexAuthStatus {
  external: boolean;
  configured: boolean;
  login_id: string | null;
  error: string;
}

export type CodexLoginMethod = "browser" | "device_code";

export type CodexAuthorization = { id: string; url: string } & (
  | { method: "browser" }
  | { method: "device_code"; user_code: string }
);

/** 页面展示的快照不回传凭证明文。 */
export interface ChatGPTSnapshot {
  token_configured: boolean;
  oauth: CodexAuthStatus;
  /** 只有发起登录的请求会收到授权链接或设备码。 */
  authorization?: CodexAuthorization;
}

/** 保存配置时的请求体；token 留空或不传表示保持原值，传 null 表示清除。 */
export interface ChatGPTConfigInput {
  token?: string | null;
}
