import type { Context, SlotProps } from "cordis-plugin-sdk/client";
import { Alert, Badge, EmptyState, Field, PageHeader, Select, Spinner, Status, Tooltip } from "cordis-plugin-sdk/ui";
import { useEffect, useState } from "react";
import { type LogEntry, type LogPage, logLevels } from "../../shared/logs.ts";
import css from "./style.module.css?plugin";

export { styles } from "./style.module.css?plugin";

const maxEntries = 200;
const fullTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });
const shortTime = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium" });
const levelLabels = { debug: "调试", info: "信息", warn: "警告", error: "错误" } as const;
const levelTones = { debug: "neutral", info: "ok", warn: "warn", error: "fail" } as const;

export const inject = ["slots"];

export function apply(ctx: Context) {
  ctx.slots.registerNav({ id: "logging.nav", order: 20, label: "运行日志", description: "查看宿主与插件的近期日志" });
  ctx.slots.register({ name: "main", id: "logging.page" }, LoggingPage);
}

function LoggingPage({ apiBase, meta, navigate }: SlotProps) {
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

  const knownSources = source && !sources.includes(source) ? [...sources, source] : sources;
  const sourceOptions = [
    { value: "", label: "全部来源" },
    ...knownSources.map((name) => ({ value: name, label: name })),
  ];
  const levelOptions = [
    { value: "", label: "全部等级" },
    ...logLevels.map((name) => ({ value: name, label: levelLabels[name] })),
  ];

  return (
    <section className="plugin-page" aria-label="运行日志">
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      <div className={css.toolbar}>
        <Field label="来源" htmlFor="logging-source">
          <Select id="logging-source" value={source} onValueChange={setSource} options={sourceOptions} />
        </Field>
        <Field label="等级" htmlFor="logging-level">
          <Select id="logging-level" value={level} onValueChange={setLevel} options={levelOptions} />
        </Field>
        <Status tone={error ? "fail" : "ok"}>{error ? "重试中" : `已加载 ${entries.length} 条`}</Status>
      </div>
      {error && <Alert tone="fail">{error}</Alert>}
      {loading ? (
        <output className={css.loading}>
          <Spinner label="正在读取日志" />
          正在读取日志…
        </output>
      ) : !error && entries.length === 0 ? (
        <EmptyState title="没有符合条件的日志">调整来源或等级筛选后，新日志会自动出现在这里。</EmptyState>
      ) : (
        <ul className={css.list}>
          {entries.toReversed().map((entry) => (
            <LogRow key={entry.sequence} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  );
}

function LogRow({ entry }: { entry: LogEntry }) {
  return (
    <li className={css.row} data-level={entry.level}>
      <div className={css.rowHead}>
        <Badge tone={levelTones[entry.level]}>{levelLabels[entry.level]}</Badge>
        <span className={css.source}>{entry.source}</span>
        <Tooltip content={fullTime.format(new Date(entry.time))}>
          <time className={css.time} dateTime={entry.time}>
            {shortTime.format(new Date(entry.time))}
          </time>
        </Tooltip>
      </div>
      <div className={css.message}>{entry.message}</div>
      {Object.keys(entry.fields).length > 0 && (
        <div className={css.fields}>
          {Object.entries(entry.fields).map(([key, value]) => (
            <code key={key}>
              {key}={String(value)}
            </code>
          ))}
        </div>
      )}
    </li>
  );
}
