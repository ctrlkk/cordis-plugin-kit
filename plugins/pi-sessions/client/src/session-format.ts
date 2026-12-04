/** 会话查看页的纯函数工具：格式化、条目分类。 */

export interface ContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  name?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

export interface PiMessage {
  role?: string;
  content?: string | ContentBlock[];
  sections?: Record<string, string | null>;
  model?: string;
  provider?: string;
  usage?: Record<string, number>;
  stopReason?: string;
  errorMessage?: string;
}

export const roleLabels: Record<string, string> = {
  user: "用户",
  assistant: "助手",
  system: "系统",
  toolResult: "工具结果",
};

export const typeLabels: Record<string, string> = {
  session_info: "会话信息",
  model_change: "模型切换",
  thinking_level_change: "思考等级",
  custom_message: "自定义消息",
  compact: "上下文压缩",
};

export const systemSectionLabels: Record<string, string> = {
  current_date: "当前日期",
  sticker_library: "贴纸库",
  long_term_memory: "长期记忆",
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function toDate(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 绝对时间：列表与详情统一用这个，保证宽度稳定。 */
export function formatTime(value: string): string {
  const date = toDate(value);
  if (!date) return value || "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

/** 相对时间：列表里扫一眼就能判断新旧。 */
export function formatRelative(value: string, now = Date.now()): string {
  const date = toDate(value);
  if (!date) return "";
  const diff = now - date.getTime();
  if (diff < 0) return "刚刚";
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return formatTime(value);
}

export function messageOf(data: Record<string, unknown>): PiMessage | null {
  const message = (data as { message?: unknown }).message;
  return message && typeof message === "object" ? (message as PiMessage) : null;
}

export function contentBlocks(message: PiMessage): ContentBlock[] {
  if (Array.isArray(message.content)) return message.content;
  return message.content ? [{ type: "text", text: message.content }] : [];
}

/** 从 token 用量里挑出值得展示的字段。 */
export function usageParts(usage: Record<string, number> | undefined): { label: string; value: number }[] {
  if (!usage) return [];
  const parts: { label: string; value: number }[] = [];
  if (usage.input) parts.push({ label: "输入", value: usage.input });
  if (typeof usage.cacheRead === "number" && usage.cacheRead > 0) {
    parts.push({ label: "缓存命中", value: usage.cacheRead });
  }
  if (usage.output) parts.push({ label: "输出", value: usage.output });
  if (usage.totalTokens) parts.push({ label: "合计", value: usage.totalTokens });
  return parts;
}

export function usageText(usage: Record<string, number> | undefined): string {
  return usageParts(usage)
    .map((part) => `${part.label} ${part.value}`)
    .join(" · ");
}

/** 数字千分位，用于 token 与消息计数。 */
export function formatCount(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("en-US") : "—";
}

/** 会话列表的排序维度。 */
export type SortKey = "recent" | "messages" | "size" | "name";

export const sortOptions: readonly { value: SortKey; label: string }[] = [
  { value: "recent", label: "最近活动" },
  { value: "messages", label: "消息数" },
  { value: "size", label: "文件大小" },
  { value: "name", label: "名称" },
];
