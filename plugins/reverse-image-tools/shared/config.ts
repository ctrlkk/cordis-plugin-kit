/** 页面展示的快照：只回传 API Key 是否已配置，不回传明文。 */
export interface ReverseImageSnapshot {
  key_configured: boolean;
}

/** 保存配置时的请求体；留空或不传表示保持原值，传 null 表示清除。 */
export interface ReverseImageConfigInput {
  api_key?: string | null;
}
