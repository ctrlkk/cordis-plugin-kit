/** 会话列表里的一条摘要。 */
export interface SessionSummary {
  /** 会话文件名（不含目录）。 */
  file: string;
  /** 会话完整 ID（首行 session 记录）。 */
  sessionId: string;
  /** 展示名：取最后一次 session_info 的 name，缺省回退到文件名。 */
  name: string;
  /** 会话工作目录。 */
  cwd: string;
  /** 首条记录时间。 */
  startedAt: string;
  /** 最后一条带时间戳的记录时间。 */
  lastAt: string;
  /** message 记录条数。 */
  messageCount: number;
  /** JSONL 总行数（不含空行）。 */
  entryCount: number;
  /** 文件大小（字节）。 */
  sizeBytes: number;
  /** 最后一次 model_change 对应的 provider/modelId。 */
  model: string;
}

/** 设置项：自定义会话目录，留空表示使用 pi-agent 的默认目录。 */
export interface PiSessionSettings {
  sessionsDir: string;
}

export interface SessionsSnapshot {
  settings: PiSessionSettings;
  /** 实际生效的会话目录。 */
  resolvedDir: string;
  /** 目录是否存在。 */
  dirExists: boolean;
  sessions: SessionSummary[];
}

/** 会话详情里的一行记录：line 为 JSONL 行号，data 为原始 JSON。 */
export interface SessionEntryPayload {
  line: number;
  data: Record<string, unknown>;
}

export interface SessionDetail {
  summary: SessionSummary;
  entries: SessionEntryPayload[];
  /** 解析失败的行号列表。 */
  brokenLines: number[];
}
