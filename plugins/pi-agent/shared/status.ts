export const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const modelTextMaxLength = 128;
export const splitterMin = 1;
export const splitterMax = { max_length: 100_000, max_sentence_num: 1000, max_split_num: 100 } as const;

export type ThinkingLevel = (typeof thinkingLevels)[number];

/** Pi 模型选择；字段名沿用 fatfish config.json 的 model 段。 */
export interface ModelSelection {
  provider: string;
  id: string;
  thinking_level: ThinkingLevel;
}

/** 回复拆分设置；字段名沿用 fatfish config.json 的 splitter 段。 */
export interface SplitterSettings {
  enable: boolean;
  max_length: number;
  max_sentence_num: number;
  max_split_num: number;
  remove_bracketed_narration: boolean;
}

export interface PiAgentSettings {
  /** 默认关闭；配置好模型与凭据后打开，才会接入消息调度。 */
  enabled: boolean;
  model: ModelSelection;
  splitter: SplitterSettings;
}

export interface ModelCheck {
  status: "unchecked" | "checking" | "ok" | "error";
  error?: string;
  /** 检查通过时的模型能力摘要。 */
  model?: { provider: string; id: string; contextWindow: number; input: string[]; auth?: string };
}

export interface FileState {
  path: string;
  exists: boolean;
}

export type RunOutcome = "completed" | "failed" | "aborted";

export interface PiAgentStatus {
  settings: PiAgentSettings;
  /** 当前角色提示词全文。 */
  role: string;
  /** 是否已把本插件注册为调度器的 Agent。 */
  registered: boolean;
  /** 调度器当前接入的 Agent 名称。 */
  agent: string | null;
  model: ModelCheck;
  /** Pi 的模型与凭据文件，由用户手动放置。 */
  files: { models: FileState; auth: FileState };
  workspace: { root: string; extensions: string[] };
  /** 本轮会话可用的工具名。 */
  tools: string[];
  lastRun?: { at: string; outcome: RunOutcome; durationMs: number };
}
