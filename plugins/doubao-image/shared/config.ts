/** 本地历史配置沿用原有值：0 普通会话，2 单次工具消息。水印由豆包账号单独管理。 */
export type DoubaoMemoryType = 0 | 2;

export interface DoubaoImageModel {
  key: string;
  label: string;
  requires_upgrade: boolean;
}

/** 页面展示的快照：只回传凭证是否已配置，不回传明文。 */
export interface DoubaoSnapshot {
  session_configured: boolean;
  /** 已保存的 ttwid 是否配置（可选，带上更稳）。 */
  ttwid_configured: boolean;
  memory_type: DoubaoMemoryType;
  /** null 表示跟随豆包返回的首个可用模型。 */
  model: string | null;
  models: DoubaoImageModel[];
  models_error?: string;
}

/** 保存配置时的请求体；凭证留空或不传表示保持原值，传 null 表示清除。 */
export interface DoubaoConfigInput {
  sessionid?: string | null;
  ttwid?: string | null;
  memory_type?: DoubaoMemoryType;
  model?: string | null;
}
