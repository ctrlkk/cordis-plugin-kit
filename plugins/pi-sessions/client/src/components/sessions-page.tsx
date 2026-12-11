import type { SlotProps } from "cordis-plugin-sdk/client";
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  ToastProvider,
  useToast,
} from "cordis-plugin-sdk/ui";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionDetail, SessionEntryPayload, SessionSummary, SessionsSnapshot } from "../../../shared/types.ts";
import { Markdown, MarkdownSourceDialog } from "../markdown.tsx";
import {
  type ContentBlock,
  contentBlocks,
  formatBytes,
  formatCount,
  formatRelative,
  formatTime,
  messageOf,
  type PiMessage,
  roleLabels,
  type SortKey,
  sortOptions,
  systemSectionLabels,
  typeLabels,
  usageParts,
} from "../session-format.ts";
import css from "../style.module.css?plugin";
import { VirtualRows } from "./virtual-rows.tsx";

interface TimelineItem {
  entry: SessionEntryPayload;
  message: PiMessage | null;
  role: string;
}

const sessionKey = (session: SessionSummary) => session.file;
const estimateSessionSize = () => 96;
const timelineKey = ({ entry }: TimelineItem) => entry.line;
const estimateEntrySize = ({ entry }: TimelineItem) => (entry.data.type === "message" ? 160 : 40);

export function SessionsPage({ apiBase, meta, navigate }: SlotProps) {
  return (
    <ToastProvider>
      <SessionsPageBody apiBase={apiBase} meta={meta} navigate={navigate} />
    </ToastProvider>
  );
}

function SessionsPageBody({ apiBase, meta, navigate }: Pick<SlotProps, "apiBase" | "meta" | "navigate">) {
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SessionsSnapshot | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [dirInput, setDirInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("recent");
  /** 打开详情的请求序号：丢弃过期的响应，避免快速连点时旧结果覆盖新结果。 */
  const detailRequest = useRef(0);
  const lastOpenedFile = useRef<string | null>(null);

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
      closeDetail();
      lastOpenedFile.current = null;
      toast({ title: "会话目录已更新", tone: "ok" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存设置失败。");
    } finally {
      setBusy(false);
    }
  }

  async function openSession(summary: SessionSummary) {
    const request = ++detailRequest.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const response = await fetch(`${apiBase}/session/${encodeURIComponent(summary.file)}`);
      const data = await response.json();
      if (!response.ok) throw new Error((data as { error?: string }).error ?? "读取会话文件失败。");
      if (request === detailRequest.current) {
        lastOpenedFile.current = summary.file;
        // 在时间线挂载前移动页面，让虚拟列表从详情顶部计算可见范围。
        window.scrollTo({ top: 0, behavior: "instant" });
        setDetail(data as SessionDetail);
      }
    } catch (err) {
      if (request === detailRequest.current) {
        setDetailError(err instanceof Error ? err.message : "读取会话文件失败。");
      }
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }

  function closeDetail() {
    detailRequest.current++;
    setDetail(null);
    setDetailError("");
    setDetailLoading(false);
  }

  const sessions = snapshot?.sessions ?? [];

  const sortedSessions = useMemo(() => {
    const sorted = [...sessions];
    sorted.sort((a, b) => {
      switch (sortKey) {
        case "messages":
          return b.messageCount - a.messageCount;
        case "size":
          return b.sizeBytes - a.sizeBytes;
        case "name":
          return a.name.localeCompare(b.name, "zh-CN");
        default:
          return (b.lastAt || b.startedAt).localeCompare(a.lastAt || a.startedAt);
      }
    });
    return sorted;
  }, [sessions, sortKey]);

  const totals = useMemo(
    () => ({
      messages: sessions.reduce((sum, session) => sum + session.messageCount, 0),
      bytes: sessions.reduce((sum, session) => sum + session.sizeBytes, 0),
    }),
    [sessions],
  );

  const dirDirty = snapshot !== null && dirInput !== snapshot.settings.sessionsDir;

  if (detail) {
    return (
      <>
        <PageHeader
          title={meta.name}
          description={meta.description}
          onBack={() => navigate(null)}
          actions={
            <Button variant="secondary" onClick={closeDetail}>
              返回列表
            </Button>
          }
        />
        <section className="plugin-page" aria-label="Pi 会话详情">
          {detailError && <Alert tone="fail">{detailError}</Alert>}
          {/* 切换会话时重置筛选和折叠状态。 */}
          <SessionDetailView key={detail.summary.file} detail={detail} />
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={meta.name}
        description={meta.description}
        onBack={() => navigate(null)}
        actions={
          <Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>
            {loading ? "加载中…" : "刷新"}
          </Button>
        }
      />
      <section className="plugin-page" aria-label="Pi 会话">
        <div className={css.panel}>
          <Field
            label="会话目录"
            hint={
              snapshot?.dirExists
                ? `当前：${snapshot.resolvedDir}`
                : `目录不存在：${snapshot?.resolvedDir ?? "（加载中）"}`
            }
          >
            <div className={css.dirRow}>
              <Input
                value={dirInput}
                onChange={(event) => setDirInput(event.target.value)}
                placeholder="留空则使用 pi-agent 的默认会话目录"
                disabled={busy}
              />
              <Button
                variant={dirDirty ? "primary" : "secondary"}
                disabled={busy || loading || !dirDirty}
                onClick={() => void saveDir()}
              >
                {busy ? "保存中…" : "保存"}
              </Button>
            </div>
          </Field>
        </div>

        {error && <Alert tone="fail">{error}</Alert>}
        {snapshot && !snapshot.dirExists && (
          <Alert tone="warn">会话目录不存在，请确认路径后保存。Pi Agent 产生会话后这里会显示记录。</Alert>
        )}

        {sessions.length > 0 && (
          <div className={css.toolbar}>
            <span className={css.sort}>
              <Select
                value={sortKey}
                onValueChange={(value) => setSortKey(value as SortKey)}
                options={sortOptions}
                placeholder="排序方式"
              />
            </span>
            <span className={css.toolbarStat}>
              {`${sessions.length} 个会话 · ${formatCount(totals.messages)} 条消息 · ${formatBytes(totals.bytes)}`}
            </span>
          </div>
        )}

        <div aria-busy={loading}>
          {loading && sessions.length === 0 && (
            <output className={css.loading}>
              <Spinner label="正在读取会话列表" />
              正在读取会话列表…
            </output>
          )}
          {!loading && !error && sessions.length === 0 && (
            <EmptyState title="没有找到会话文件">
              {snapshot?.dirExists
                ? "目录里还没有 .jsonl 会话文件，等 Pi Agent 跑过对话后再来看看。"
                : "请检查上方会话目录是否正确。"}
            </EmptyState>
          )}
          {sortedSessions.length > 0 && (
            <VirtualRows
              items={sortedSessions}
              itemKey={sessionKey}
              estimateSize={estimateSessionSize}
              label="会话列表"
              initialIndex={sortedSessions.findIndex((session) => session.file === lastOpenedFile.current)}
              renderItem={(session) => (
                <button
                  type="button"
                  className={css.sessionCard}
                  onClick={() => void openSession(session)}
                  aria-label={`查看会话：${session.name}`}
                >
                  <span className={css.sessionHead}>
                    <span className={css.sessionName}>{session.name}</span>
                    <time
                      className={css.sessionTime}
                      dateTime={session.lastAt || session.startedAt}
                      title={formatTime(session.lastAt || session.startedAt)}
                    >
                      {formatRelative(session.lastAt || session.startedAt)}
                    </time>
                  </span>
                  <span className={css.sessionMeta}>
                    <span>{formatCount(session.messageCount)} 条消息</span>
                    <span>{formatBytes(session.sizeBytes)}</span>
                    {session.model && <Badge tone="ok">{session.model}</Badge>}
                    {session.cwd && <span className={css.sessionCwd}>{session.cwd}</span>}
                  </span>
                </button>
              )}
            />
          )}
        </div>

        {detailLoading && (
          <output className={css.loading}>
            <Spinner label="正在读取会话详情" />
            正在读取会话详情…
          </output>
        )}
      </section>
    </>
  );
}

function SessionDetailView({ detail }: { detail: SessionDetail }) {
  const { summary, entries, brokenLines } = detail;
  const [roleFilter, setRoleFilter] = useState("all");
  const timelineRef = useRef<HTMLDivElement>(null);
  const expanded = useRef(new Set<string>());

  function changeRoleFilter(value: string) {
    const timeline = timelineRef.current;
    if (timeline && timeline.getBoundingClientRect().top < 0) {
      timeline.scrollIntoView({ block: "start", behavior: "instant" });
    }
    setRoleFilter(value);
  }

  /** 预先算好每条记录的角色，过滤时不必重复解析。 */
  const classified = useMemo(
    () =>
      entries.map((entry) => {
        const message = entry.data.type === "message" ? messageOf(entry.data) : null;
        return {
          entry,
          message,
          role: message ? (message.role ?? "unknown") : "meta",
        };
      }),
    [entries],
  );

  const roleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of classified) counts.set(item.role, (counts.get(item.role) ?? 0) + 1);
    return counts;
  }, [classified]);

  const filtered = useMemo(
    () => classified.filter((item) => roleFilter === "all" || item.role === roleFilter),
    [classified, roleFilter],
  );

  const roleOptions = useMemo(() => {
    const order = ["user", "assistant", "toolResult", "system", "meta"];
    const options = [{ value: "all", label: `全部 ${classified.length}` }];
    for (const role of order) {
      const count = roleCounts.get(role);
      if (count) options.push({ value: role, label: `${roleLabels[role] ?? "事件"} ${count}` });
    }
    for (const role of roleCounts.keys()) {
      if (!order.includes(role)) {
        options.push({ value: role, label: `${roleLabels[role] ?? role} ${roleCounts.get(role)}` });
      }
    }
    return options;
  }, [classified.length, roleCounts]);

  const usageTotals = useMemo(() => {
    const total = { input: 0, output: 0, cacheRead: 0, totalTokens: 0 };
    for (const { message } of classified) {
      const usage = message?.usage;
      if (!usage) continue;
      total.input += usage.input ?? 0;
      total.output += usage.output ?? 0;
      total.cacheRead += usage.cacheRead ?? 0;
      total.totalTokens += usage.totalTokens ?? 0;
    }
    return total;
  }, [classified]);

  return (
    <>
      <div className={css.summary}>
        <h2 className={css.summaryTitle}>{summary.name}</h2>
        <dl className={css.facts}>
          <div>
            <dt>会话 ID</dt>
            <dd className={css.mono}>{summary.sessionId}</dd>
          </div>
          <div>
            <dt>时间范围</dt>
            <dd>
              {formatTime(summary.startedAt)} ~ {formatTime(summary.lastAt)}
            </dd>
          </div>
          <div>
            <dt>消息 / 记录</dt>
            <dd>
              {formatCount(summary.messageCount)} / {formatCount(summary.entryCount)}
            </dd>
          </div>
          <div>
            <dt>文件大小</dt>
            <dd>{formatBytes(summary.sizeBytes)}</dd>
          </div>
          {summary.model && (
            <div>
              <dt>模型</dt>
              <dd>{summary.model}</dd>
            </div>
          )}
          {usageTotals.totalTokens > 0 && (
            <div>
              <dt>累计 Token</dt>
              <dd>
                {formatCount(usageTotals.totalTokens)}
                <span className={css.factNote}>
                  输入 {formatCount(usageTotals.input)} · 输出 {formatCount(usageTotals.output)} · 缓存{" "}
                  {formatCount(usageTotals.cacheRead)}
                </span>
              </dd>
            </div>
          )}
          {summary.cwd && (
            <div className={css.factWide}>
              <dt>工作目录</dt>
              <dd className={css.mono}>{summary.cwd}</dd>
            </div>
          )}
        </dl>
      </div>

      {brokenLines.length > 0 && (
        <Alert tone="warn">
          有 {brokenLines.length} 行无法解析（行号：{brokenLines.slice(0, 20).join("、")}
          {brokenLines.length > 20 ? " …" : ""}）
        </Alert>
      )}

      <div ref={timelineRef}>
        <div className={`${css.toolbar} ${css.toolbarSticky}`}>
          <span className={css.sort}>
            <Select
              value={roleFilter}
              onValueChange={changeRoleFilter}
              options={roleOptions}
              placeholder="按角色筛选"
            />
          </span>
          <span className={css.toolbarStat}>
            {roleFilter === "all" ? `共 ${entries.length} 条记录` : `匹配 ${filtered.length} / ${entries.length}`}
          </span>
        </div>

        {filtered.length === 0 ? (
          <EmptyState title="没有匹配的记录">调整角色筛选后再试。</EmptyState>
        ) : (
          <VirtualRows
            key={roleFilter}
            items={filtered}
            itemKey={timelineKey}
            estimateSize={estimateEntrySize}
            label="会话时间线"
            renderItem={({ entry, message }) => (
              <EntryRow entry={entry} message={message} expanded={expanded.current} />
            )}
          />
        )}
      </div>
    </>
  );
}

/** 折叠块触发器的小箭头：闭合朝右，展开后旋转 90° 朝下。 */
function ChevronIcon() {
  return (
    <svg
      className={css.sessionChevron}
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

interface EntryDetailsProps {
  id: string;
  expanded: Set<string>;
  kind?: string;
  children: ReactNode;
}

function EntryDetails({ id, expanded, kind, children }: EntryDetailsProps) {
  const [open, setOpen] = useState(() => expanded.has(id));
  return (
    <details
      className={css.sessionDetails}
      data-kind={kind}
      open={open}
      onToggle={(event) => {
        const isOpen = event.currentTarget.open;
        if (isOpen) expanded.add(id);
        else expanded.delete(id);
        setOpen(isOpen);
      }}
    >
      {children}
    </details>
  );
}

const EntryRow = memo(function EntryRow({
  entry,
  message,
  expanded,
}: {
  entry: SessionEntryPayload;
  message: PiMessage | null;
  expanded: Set<string>;
}) {
  const { data } = entry;
  const timestamp = typeof data.timestamp === "string" ? data.timestamp : "";
  if (data.type === "message") {
    return <MessageEntry line={entry.line} timestamp={timestamp} message={message} expanded={expanded} />;
  }
  const label = typeLabels[String(data.type)] ?? String(data.type);
  return (
    <div className={`${css.entry} ${css.entryMeta}`}>
      <EntryDetails id={`${entry.line}:meta`} expanded={expanded} kind="meta">
        <summary>
          <span className={css.entryHead}>
            <span className={css.entryRole}>{label}</span>
            <span className={css.entryLine}>行 {entry.line}</span>
            {timestamp && <time dateTime={timestamp}>{formatTime(timestamp)}</time>}
          </span>
          <ChevronIcon />
        </summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </EntryDetails>
    </div>
  );
});

function MessageEntry({
  line,
  timestamp,
  message,
  expanded,
}: {
  line: number;
  timestamp: string;
  message: PiMessage | null;
  expanded: Set<string>;
}) {
  if (!message) {
    return (
      <div className={css.entry}>
        <div className={css.entryHead}>
          <span className={css.entryRole}>消息</span>
          <span className={css.entryLine}>行 {line}</span>
        </div>
        <Alert tone="fail">这条消息记录的格式无法识别。</Alert>
      </div>
    );
  }
  const role = message.role ?? "unknown";
  const roleLabel = roleLabels[role] ?? role;
  const blocks = contentBlocks(message);
  const usage = usageParts(message.usage);
  const model = [message.provider, message.model].filter(Boolean).join("/");
  const sections = role === "system" ? Object.entries(message.sections ?? {}) : [];
  return (
    <div className={css.entry} data-role={role}>
      <div className={css.entryHead}>
        <span className={css.entryRole}>{roleLabel}</span>
        {model && <span className={css.entryModel}>{model}</span>}
        <span className={css.entryLine}>行 {line}</span>
        {timestamp && <time dateTime={timestamp}>{formatTime(timestamp)}</time>}
        <MarkdownSourceDialog blocks={blocks} role={roleLabel} line={line} />
      </div>
      {usage.length > 0 && (
        <div className={css.usage}>
          {usage.map((part) => (
            <span key={part.label}>
              {part.label} <b>{formatCount(part.value)}</b>
            </span>
          ))}
        </div>
      )}
      {message.errorMessage && <p className={css.entryError}>出错：{message.errorMessage}</p>}
      {blocks.map((block, index) => (
        <ContentBlockView
          key={`${block.type ?? "unknown"}-${index}`}
          block={block}
          id={`${line}:block:${index}`}
          expanded={expanded}
        />
      ))}
      {sections.map(([name, section]) =>
        section === null ? (
          <p key={name} className={css.entryNote}>
            已移除：{systemSectionLabels[name] ?? name}
          </p>
        ) : (
          <EntryDetails key={name} id={`${line}:section:${name}`} expanded={expanded}>
            <summary>
              <ChevronIcon />
              <span>{systemSectionLabels[name] ?? name}</span>
            </summary>
            <pre>{section}</pre>
          </EntryDetails>
        ),
      )}
    </div>
  );
}

function ContentBlockView({ block, id, expanded }: { block: ContentBlock; id: string; expanded: Set<string> }) {
  if (block.type === "text" && typeof block.text === "string") {
    return <Markdown text={block.text} />;
  }
  if (block.type === "thinking" && typeof block.thinking === "string") {
    return (
      <EntryDetails id={id} expanded={expanded} kind="thinking">
        <summary>
          <ChevronIcon />
          <span>思考过程</span>
        </summary>
        <div className={css.sessionDetailsBody}>
          <Markdown text={block.thinking} />
        </div>
      </EntryDetails>
    );
  }
  if (block.type === "toolCall") {
    return (
      <EntryDetails id={id} expanded={expanded} kind="toolcall">
        <summary>
          <ChevronIcon />
          <span>
            工具调用 <b>{block.name ?? "未知"}</b>
          </span>
        </summary>
        <pre>{JSON.stringify(block.arguments ?? {}, null, 2)}</pre>
      </EntryDetails>
    );
  }
  return (
    <EntryDetails id={id} expanded={expanded} kind="raw">
      <summary>
        <ChevronIcon />
        <span>{block.type ?? "未知类型"}</span>
      </summary>
      <pre>{JSON.stringify(block, null, 2)}</pre>
    </EntryDetails>
  );
}
