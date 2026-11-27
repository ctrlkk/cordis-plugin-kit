import type { ClientConfig, Context, SlotProps } from "cordis-plugin-sdk/client";
import { useEffect, useState } from "react";
export { default as styles } from "./style.css?inline";

export const inject = ["slots"];

export function apply(ctx: Context, _config: ClientConfig) {
  ctx.slots.register({ name: "sidebar", id: "pulse.nav", order: 20 }, PulseNavigation);
  ctx.slots.register({ name: "main", id: "pulse.page" }, PulsePage);
  ctx.slots.register({ name: "dashboard", id: "pulse.summary", order: 20 }, PulseSummary);
}

interface Pulse {
  ticks: number;
  startedAt: string;
  now: string;
  pid: number;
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

function PulseNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>运行脉搏</strong>
        <small>实时计数，观察插件生命周期</small>
      </span>
    </button>
  );
}

function PulseSummary({ apiBase, pluginId, navigate }: SlotProps) {
  const { pulse, loading, error } = usePulse(apiBase);
  return (
    <section className="plugin-dashboard-card pulse-summary" aria-label="运行脉搏摘要" aria-busy={loading}>
      <header>
        <h3>运行脉搏</h3>
      </header>
      {loading && <p className="muted">正在连接运行脉搏…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {pulse && (
        <dl className="pulse-summary-metrics">
          <div>
            <dt>累计跳动</dt>
            <dd className="pulse-summary-ticks">{pulse.ticks}</dd>
          </div>
          <div>
            <dt>本次启用时间</dt>
            <dd>
              <time dateTime={pulse.startedAt}>{new Date(pulse.startedAt).toLocaleString("zh-CN")}</time>
            </dd>
          </div>
        </dl>
      )}
      <button className="button secondary" type="button" onClick={() => navigate(pluginId)}>
        查看运行状态
      </button>
    </section>
  );
}

function PulsePage({ apiBase }: SlotProps) {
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "计数归零失败。");
    } finally {
      setResetting(false);
    }
  }

  return (
    <section className="plugin-page" aria-label="运行脉搏">
      <header className="page-heading">
        <button
          className="button secondary"
          type="button"
          disabled={loading || resetting || !pulse}
          onClick={() => void reset()}
        >
          {resetting ? "正在归零…" : "计数归零"}
        </button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && <output className="muted">正在连接运行脉搏…</output>}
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
