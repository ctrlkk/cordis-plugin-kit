import type { SlotProps } from "cordis-plugin-sdk/client";
import {
  Alert,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Spinner,
  ToastProvider,
  useToast,
} from "cordis-plugin-sdk/ui";
import { useCallback, useEffect, useState } from "react";
import type { SessionDetail, SessionEntryPayload, SessionSummary, SessionsSnapshot } from "../../../shared/types.ts";

const roleLabels: Record<string, string> = {
  user: "用户",
  assistant: "助手",
  system: "系统",
  toolResult: "工具结果",
};

const typeLabels: Record<string, string> = {
  session_info: "会话信息",
  model_change: "模型切换",
  thinking_level_change: "思考等级",
  custom_message: "自定义消息",
  compact: "上下文压缩",
};

const systemSectionLabels: Record<string, string> = {
  current_date: "当前日期",
  sticker_library: "贴纸库",
  long_term_memory: "长期记忆",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

interface ContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  name?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

interface PiMessage {
  role?: string;
  content?: string | ContentBlock[];
  sections?: Record<string, string | null>;
  model?: string;
  provider?: string;
  usage?: Record<string, number>;
  stopReason?: string;
  errorMessage?: string;
}

function messageOf(entry: SessionEntryPayload): PiMessage | null {
  const message = (entry.data as { message?: unknown }).message;
  return message && typeof message === "object" ? (message as PiMessage) : null;
}

/** 从 token 用量里挑出值得展示的字段。 */
function usageText(usage: Record<string, number> | undefined): string {
  if (!usage) return "";
  const parts: string[] = [];
  if (usage.input) parts.push(`输入 ${usage.input}`);
  if (typeof usage.cacheRead === "number") parts.push(`缓存命中 ${usage.cacheRead}`);
  if (usage.output) parts.push(`输出 ${usage.output}`);
  if (usage.totalTokens) parts.push(`共 ${usage.totalTokens}`);
  return parts.join(" · ");
}

export function SessionsPage({ apiBase, meta, navigate }: SlotProps) {
  return (
    <ToastProvider>
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      <SessionsPageBody apiBase={apiBase} />
    </ToastProvider>
  );
}

function SessionsPageBody({ apiBase }: { apiBase: string }) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SessionsSnapshot | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [dirInput, setDirInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`${apiBase}/`, { signal });
        if (!response.ok) throw new Error("加载会话列表失败，请稍后重试。");
        const data: SessionsSnapshot = await response.json();
        if (!signal?.aborted) {
          setSnapshot(data);
          setDirInput(data.settings.sessionsDir);
        }
      } catch (err) {
        if (!signal?.aborted) setError(err instanceof Error ? err.message : "加载会话列表失败。");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [apiBase],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  async function saveDir() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionsDir: dirInput }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error((data as { error?: string }).error ?? "保存设置失败。");
      setSnapshot(data as SessionsSnapshot);
      setDetail(null);
      toast({ title: "会话目录已更新", tone: "ok" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存设置失败。");
    } finally {
      setBusy(false);
    }
  }

  async function openSession(summary: SessionSummary) {
    setDetailLoading(true);
    setDetailError("");
    try {
      const response = await fetch(`${apiBase}/session/${encodeURIComponent(summary.file)}`);
      const data = await response.json();
      if (!response.ok) throw new Error((data as { error?: string }).error ?? "读取会话文件失败。");
      setDetail(data as SessionDetail);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "读取会话文件失败。");
    } finally {
      setDetailLoading(false);
    }
  }

  if (detail) {
    return (
      <section className="plugin-page" aria-label="Pi 会话详情">
        <div className="page-actions">
          <Button variant="secondary" onClick={() => setDetail(null)}>
            返回列表
          </Button>
        </div>
        {detailError && <Alert tone="fail">{detailError}</Alert>}
        <SessionDetail detail={detail} />
      </section>
    );
  }

  const sessions = snapshot?.sessions ?? [];

  return (
    <section className="plugin-page" aria-label="Pi 会话">
      <div className="page-actions">
        <Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>
          {loading ? "加载中…" : "刷新"}
        </Button>
      </div>
      <Field
        label="会话目录"
        hint={snapshot?.dirExists ? `当前：${snapshot.resolvedDir}` : `目录不存在：${snapshot?.resolvedDir ?? ""}`}
      >
        <Input
          value={dirInput}
          onChange={(event) => setDirInput(event.target.value)}
          placeholder="留空则使用 pi-agent 的默认会话目录"
          disabled={busy}
        />
      </Field>
      <div className="inline-actions">
        <Button variant="secondary" disabled={busy || loading} onClick={() => void saveDir()}>
          {busy ? "保存中…" : "保存目录"}
        </Button>
      </div>
      {error && <Alert tone="fail">{error}</Alert>}
      <div aria-busy={loading}>
        {loading && (
          <p className="pi-sessions-loading" role="status">
            <Spinner label="正在读取会话列表" />
            正在读取会话列表…
          </p>
        )}
        {!loading && !error && sessions.length === 0 && (
          <EmptyState title="没有找到会话文件">
            {snapshot?.dirExists
              ? "目录里还没有 .jsonl 会话文件，等 Pi Agent 跑过对话后再来看看。"
              : "请检查上方会话目录是否正确。"}
          </EmptyState>
        )}
        <ul className="session-list">
          {sessions.map((session) => (
            <li key={session.file}>
              <button
                type="button"
                className="session-card"
                onClick={() => void openSession(session)}
                aria-label={`查看会话：${session.name}`}
              >
                <span className="session-card-name">{session.name}</span>
                <span className="session-card-meta">
                  <span>{formatTime(session.lastAt || session.startedAt)}</span>
                  <span>{session.messageCount} 条消息</span>
                  {session.model && <span className="session-model">{session.model}</span>}
                  <span>{formatBytes(session.sizeBytes)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {detailLoading && (
        <p className="pi-sessions-loading" role="status">
          <Spinner label="正在读取会话详情" />
          正在读取会话详情…
        </p>
      )}
    </section>
  );
}

function SessionDetail({ detail }: { detail: SessionDetail }) {
  const { summary, entries, brokenLines } = detail;
  return (
    <>
      <div className="session-detail-header">
        <h2>{summary.name}</h2>
        <span className="session-card-meta">
          <span>会话 ID：{summary.sessionId}</span>
          <span>
            {formatTime(summary.startedAt)} ~ {formatTime(summary.lastAt)}
          </span>
          <span>{summary.messageCount} 条消息</span>
          {summary.model && <span className="session-model">{summary.model}</span>}
          <span>{formatBytes(summary.sizeBytes)}</span>
        </span>
        {summary.cwd && <span className="session-card-meta">工作目录：{summary.cwd}</span>}
        {brokenLines.length > 0 && (
          <Alert tone="fail">
            有 {brokenLines.length} 行无法解析（行号：{brokenLines.join("、")}）
          </Alert>
        )}
      </div>
      <div className="session-timeline">
        {entries.map((entry) => (
          <EntryRow key={entry.line} entry={entry} />
        ))}
      </div>
    </>
  );
}

function EntryRow({ entry }: { entry: SessionEntryPayload }) {
  const { data } = entry;
  const timestamp = typeof data.timestamp === "string" ? data.timestamp : "";
  if (data.type === "message") {
    return <MessageEntry line={entry.line} timestamp={timestamp} message={messageOf(entry)} />;
  }
  const label = typeLabels[String(data.type)] ?? String(data.type);
  return (
    <div className="entry-row entry-meta">
      <div className="entry-top">
        <span className="entry-role">{label}</span>
        <span>行 {entry.line}</span>
        {timestamp && <time dateTime={timestamp}>{formatTime(timestamp)}</time>}
      </div>
      <details className="entry-details">
        <summary>原始记录</summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </div>
  );
}

function MessageEntry({ line, timestamp, message }: { line: number; timestamp: string; message: PiMessage | null }) {
  if (!message) {
    return (
      <div className="entry-row">
        <div className="entry-top">
          <span className="entry-role">消息</span>
          <span>行 {line}</span>
        </div>
        <Alert tone="fail">这条消息记录的格式无法识别。</Alert>
      </div>
    );
  }
  const role = message.role ?? "unknown";
  const blocks = Array.isArray(message.content)
    ? message.content
    : message.content
      ? [{ type: "text", text: message.content }]
      : [];
  const usage = usageText(message.usage);
  const model = [message.provider, message.model].filter(Boolean).join("/");
  const sections = role === "system" ? Object.entries(message.sections ?? {}) : [];
  return (
    <div className="entry-row" data-role={role}>
      <div className="entry-top">
        <span className="entry-role">{roleLabels[role] ?? role}</span>
        {model && <span>{model}</span>}
        <span>行 {line}</span>
        {timestamp && <time dateTime={timestamp}>{formatTime(timestamp)}</time>}
        {usage && <span>{usage}</span>}
      </div>
      {message.errorMessage && <p className="entry-error">出错：{message.errorMessage}</p>}
      {blocks.map((block, index) => (
        <ContentBlockView key={index} block={block} />
      ))}
      {sections.map(([name, section]) =>
        section === null ? (
          <p key={name} className="entry-text">
            已移除：{systemSectionLabels[name] ?? name}
          </p>
        ) : (
          <details key={name} className="entry-details">
            <summary>{systemSectionLabels[name] ?? name}</summary>
            <pre>{section}</pre>
          </details>
        ),
      )}
    </div>
  );
}

function ContentBlockView({ block }: { block: ContentBlock }) {
  if (block.type === "text" && typeof block.text === "string") {
    return <p className="entry-text">{block.text}</p>;
  }
  if (block.type === "thinking" && typeof block.thinking === "string") {
    return (
      <details className="entry-details thinking">
        <summary>思考过程</summary>
        <pre>{block.thinking}</pre>
      </details>
    );
  }
  if (block.type === "toolCall") {
    return (
      <details className="entry-details toolcall">
        <summary>工具调用：{block.name ?? "未知"}</summary>
        <pre>{JSON.stringify(block.arguments ?? {}, null, 2)}</pre>
      </details>
    );
  }
  return (
    <details className="entry-details raw">
      <summary>{block.type ?? "未知类型"}</summary>
      <pre>{JSON.stringify(block, null, 2)}</pre>
    </details>
  );
}
