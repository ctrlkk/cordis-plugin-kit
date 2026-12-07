import type { ClientConfig, Context, SlotProps } from "cordis-plugin-sdk/client";
import { Alert, Button, PageHeader, Spinner, ToastProvider, useToast } from "cordis-plugin-sdk/ui";
import { useEffect, useState } from "react";
import css from "./style.module.css?plugin";

export { styles } from "./style.module.css?plugin";

export const inject = ["slots"];

export function apply(ctx: Context, _config: ClientConfig) {
  ctx.slots.registerNav({
    id: "pulse.nav",
    order: 20,
    label: "运行脉搏",
    description: "实时计数，观察插件生命周期",
  });
  ctx.slots.register({ name: "main", id: "pulse.page" }, PulsePage);
  ctx.slots.register({ name: "dashboard", id: "pulse.summary", order: 20 }, PulseSummary);
}

interface Pulse {
  ticks: number;
  startedAt: string;
  now: string;
  pid: number;
  memory: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  };
}

function formatMemory(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function usePulse(apiBase: string) {
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;

    async function refresh() {
      if (fetching) return;
      fetching = true;
      try {
        const response = await fetch(`${apiBase}/`, { signal: controller.signal });
        if (!response.ok) throw new Error("暂时无法读取脉搏，将在下一秒重试。");
        const data: Pulse = await response.json();
        if (!controller.signal.aborted) {
          setPulse(data);
          setError("");
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "读取脉搏失败。");
        }
      } finally {
        fetching = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    setPulse(null);
    setError("");
    setLoading(true);
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      // 插槽随插件停用而卸载，同时释放轮询及正在进行的请求。
      clearInterval(timer);
      controller.abort();
    };
  }, [apiBase]);

  return { pulse, setPulse, loading, error, setError };
}

function PulseSummary({ apiBase, pluginId, navigate }: SlotProps) {
  const { pulse, loading, error } = usePulse(apiBase);
  return (
    <section className={`plugin-dashboard-card ${css.summary}`} aria-label="运行脉搏摘要" aria-busy={loading}>
      <header>
        <h3>运行脉搏</h3>
      </header>
      {loading && (
        <p className="muted">
          <Spinner label="正在连接运行脉搏" />
        </p>
      )}
      {error && <Alert tone="fail">{error}</Alert>}
      {pulse && (
        <dl className={css.summaryMetrics}>
          <div>
            <dt>累计跳动</dt>
            <dd className={css.summaryTicks}>{pulse.ticks}</dd>
          </div>
          <div>
            <dt>本次启用时间</dt>
            <dd>
              <time dateTime={pulse.startedAt}>{new Date(pulse.startedAt).toLocaleString("zh-CN")}</time>
            </dd>
          </div>
          <div>
            <dt>进程内存（RSS）</dt>
            <dd>{formatMemory(pulse.memory.rss)}</dd>
          </div>
          <div>
            <dt>堆内存</dt>
            <dd>
              {formatMemory(pulse.memory.heapUsed)} / {formatMemory(pulse.memory.heapTotal)}
            </dd>
          </div>
        </dl>
      )}
      <Button variant="secondary" onClick={() => navigate(pluginId)}>
        查看运行状态
      </Button>
    </section>
  );
}

function PulsePage({ apiBase, meta, navigate }: SlotProps) {
  return (
    <ToastProvider>
      <PageHeader title={meta.name} description={meta.description} onBack={() => navigate(null)} />
      <PulsePageBody apiBase={apiBase} />
    </ToastProvider>
  );
}

function PulsePageBody({ apiBase }: { apiBase: string }) {
  const toast = useToast();
  const { pulse, setPulse, loading, error, setError } = usePulse(apiBase);
  const [resetting, setResetting] = useState(false);

  async function reset() {
    if (resetting) return;
    setResetting(true);
    setError("");
    try {
      const response = await fetch(`${apiBase}/reset`, { method: "POST" });
      if (!response.ok) throw new Error("计数归零失败，请重试。");
      const data: Pulse = await response.json();
      setPulse(data);
      toast({ title: "计数已归零", tone: "ok" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "计数归零失败。");
    } finally {
      setResetting(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="运行脉搏">
      <div className="page-actions">
        <Button variant="secondary" disabled={loading || resetting || !pulse} onClick={() => void reset()}>
          {resetting ? "正在归零…" : "计数归零"}
        </Button>
      </div>
      {error && <Alert tone="fail">{error}</Alert>}
      {loading && (
        <output className="muted">
          <Spinner label="正在连接运行脉搏" />
          正在连接运行脉搏…
        </output>
      )}
      {pulse && (
        <dl className="metric-grid" aria-label="插件运行状态">
          <div className="metric-card">
            <dt className="metric-label">累计跳动</dt>
            <dd className="metric-value">{pulse.ticks}</dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">进程 PID</dt>
            <dd className="metric-value">{pulse.pid}</dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">进程内存（RSS）</dt>
            <dd className="metric-value">{formatMemory(pulse.memory.rss)}</dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">堆内存（已用 / 总量）</dt>
            <dd className="metric-value">
              {formatMemory(pulse.memory.heapUsed)} / {formatMemory(pulse.memory.heapTotal)}
            </dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">外部内存</dt>
            <dd className="metric-value">{formatMemory(pulse.memory.external)}</dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">ArrayBuffers</dt>
            <dd className="metric-value">{formatMemory(pulse.memory.arrayBuffers)}</dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">本次启用时间</dt>
            <dd>
              <time dateTime={pulse.startedAt}>{new Date(pulse.startedAt).toLocaleString("zh-CN")}</time>
            </dd>
          </div>
          <div className="metric-card">
            <dt className="metric-label">服务器当前时间</dt>
            <dd>
              <time dateTime={pulse.now}>{new Date(pulse.now).toLocaleString("zh-CN")}</time>
            </dd>
          </div>
        </dl>
      )}
      <p className="muted">计数归零不改变本次启用时间。</p>
    </section>
  );
}
