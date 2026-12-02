export type JmLoginStatus = "logged_out" | "logging_in" | "logged_in" | "failed";

/** 页面展示的快照：自定义域名与内置回退域名分开展示；不回传密码。 */
export interface JmSnapshot {
  api_domains: string[];
  image_domains: string[];
  builtin_api_domains: string[];
  builtin_image_domains: string[];
  /** 已保存的账号用户名（未配置时为空字符串）。 */
  username: string;
  /** 是否已保存密码。 */
  has_password: boolean;
  logged_in: boolean;
  login_status: JmLoginStatus;
  login_error: string | null;
}

/** 保存配置时的请求体。 */
export interface JmConfigInput {
  api_domains: string[];
  image_domains: string[];
  username?: string;
  /** 留空表示保持已保存的密码不变。 */
  password?: string;
}
