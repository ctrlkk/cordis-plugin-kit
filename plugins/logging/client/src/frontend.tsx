import type { Context, SlotProps } from "cordis-plugin-sdk/client";
import { useEffect, useState } from "react";
import { type LogEntry, type LogPage, logLevels } from "../../shared/logs.ts";

const maxEntries = 200;
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "medium",
});
const levelLabels = { debug: "调试", info: "信息", warn: "警告", error: "错误" };

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.register({ name: "main", id: "logging.page" }, LoggingPage);
}

function LoggingPage({ apiBase }: SlotProps) {
  const [source, setSource] = useState("");
  const [level, setLevel] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ limit: String(maxEntries) });
    if (source) query.set("source", source);
    if (level) query.set("level", level);
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function refresh() {
      let delay = 2000;
      try {
        const response = await fetch(`${apiBase}/?${query}`, { signal: controller.signal });
        if (!response.ok) throw new Error("无法读取日志");
        const page: LogPage = await response.json();
        if (controller.signal.aborted) return;
        query.set("after", page.cursor);
        setSources(page.sources);
        setEntries((current) => (page.reset ? page.entries : [...current, ...page.entries].slice(-maxEntries)));
        setError("");
        if (page.more) delay = 0;
      } catch {
        if (!controller.signal.aborted) setError("无法读取运行日志，正在重试。");
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = setTimeout(() => void refresh(), delay);
        }
      }
    }

    setLoading(true);
    setEntries([]);
    setError("");
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, source, level]);

  const sourceOptions = source && !sources.includes(source) ? [...sources, source] : sources;
  return (
    <section className="plugin-page" aria-label="运行日志">
      <div className="inline-actions">
        <label className="field">
          来源
          <select value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="">全部来源</option>
            {sourceOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          等级
          <select value={level} onChange={(event) => setLevel(event.target.value)}>
            <option value="">全部等级</option>
            {logLevels.map((name) => (
              <option key={name} value={name}>
                {levelLabels[name]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted">显示当前进程最近的日志，自动刷新。</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <p className="muted" role="status">
          正在读取日志…
        </p>
      )}
      {!loading && !error && !entries.length && <p className="empty-state">没有符合当前筛选条件的日志。</p>}
      <ul className="note-list">
        {entries.toReversed().map((entry) => (
          <li className="note-card" key={entry.sequence}>
            <div className="note-meta">
              <span>
                <strong>{levelLabels[entry.level]}</strong> · {entry.source}
              </span>
              <time dateTime={entry.time}>{dateFormat.format(new Date(entry.time))}</time>
            </div>
            <p className="note-text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {entry.message}
            </p>
            {Object.keys(entry.fields).length > 0 && (
              <div className="inline-actions muted" style={{ flexWrap: "wrap", overflowWrap: "anywhere" }}>
                {Object.entries(entry.fields).map(([key, value]) => (
                  <code key={key}>
                    {key}={value}
                  </code>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
