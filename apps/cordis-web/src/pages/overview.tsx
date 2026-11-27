import type { ClientRuntime, ClientState } from "../runtime/runtime.ts";
import { Slot } from "../runtime/slots.tsx";
import type { HostEvent, PluginInfo } from "cordis-plugin-sdk/protocol";
import { FrontendStatus, Status } from "../components.tsx";

function eventTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function Overview({
  runtime,
  plugins,
  clients,
  events,
  loading,
  busy,
  eventError,
  refresh,
  navigate,
}: {
  runtime: ClientRuntime;
  plugins: PluginInfo[];
  clients: readonly ClientState[];
  events: HostEvent[];
  loading: boolean;
  busy: boolean;
  eventError: string | null;
  refresh: (showLoading?: boolean) => Promise<void>;
  navigate: (id: string | null) => void;
}) {
  const frontendActiveCount = clients.filter((client) => client.state === "ACTIVE").length;

  return (
    <>
      <section className="dashboard-section" aria-labelledby="dashboard-heading">
        <div className="section-heading">
          <h2 id="dashboard-heading">插件摘要</h2>
        </div>
        <div className="dashboard-slots">
          <Slot store={runtime.slots} name="dashboard" selectedId={null} navigate={navigate} />
        </div>
        {frontendActiveCount === 0 && (
          <p className="muted dashboard-empty">{loading ? "正在加载插件摘要…" : "暂无插件摘要。"}</p>
        )}
      </section>
      <section aria-labelledby="plugins-heading">
        <div className="section-heading">
          <div>
            <h2 id="plugins-heading">
              插件目录 <span>{plugins.length}</span>
            </h2>
          </div>
          <button type="button" className="text-button" disabled={loading || busy} onClick={() => void refresh(true)}>
            {loading ? "刷新中…" : "刷新列表"}
          </button>
        </div>
        {loading && plugins.length === 0 ? (
          <div className="empty-state" aria-live="polite">
            <span className="spinner" />
            <p>正在获取插件列表…</p>
          </div>
        ) : plugins.length === 0 ? (
          <div className="empty-state">
            <h3>还没有发现插件</h3>
            <p className="muted">将插件放入插件目录，然后点击「重新扫描目录」。</p>
          </div>
        ) : (
          <ul className="plugin-list">
            {plugins.map((plugin) => (
              <li className="plugin-row" key={plugin.id}>
                <div className="plugin-info">
                  <h3>{plugin.name}</h3>
                  <p className="plugin-description">{plugin.description}</p>
                  <code>{plugin.id}</code>
                </div>
                <div className="plugin-statuses">
                  <div className="plugin-state-stack">
                    <Status plugin={plugin} />
                    <FrontendStatus plugin={plugin} client={clients.find((client) => client.id === plugin.id)} />
                  </div>
                  <button className="text-button card-link" type="button" onClick={() => navigate(plugin.id)}>
                    {plugin.enabled ? "打开" : "查看"}
                  </button>
                </div>
                {plugin.error && <p className="error plugin-error">后端：{plugin.error}</p>}
                {plugin.clientBuildError && (
                  <p className="error plugin-error">前端编译失败：{plugin.clientBuildError}</p>
                )}
                {clients.find((client) => client.id === plugin.id)?.updateError && (
                  <p className="error plugin-error">
                    前端更新失败：{clients.find((client) => client.id === plugin.id)?.updateError}
                    （可打开插件后点击「重新加载」重试）
                  </p>
                )}
                {clients.find((client) => client.id === plugin.id)?.error && (
                  <p className="error plugin-error">前端：{clients.find((client) => client.id === plugin.id)?.error}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="activity-section" aria-labelledby="activity-heading">
        <div className="section-heading">
          <div>
            <h2 id="activity-heading">运行日志</h2>
          </div>
        </div>
        <div className="activity-panel">
          {eventError && (
            <p className="error" role="alert">
              日志同步失败：{eventError}
            </p>
          )}
          {events.length === 0 ? (
            <div className="log-empty">
              {loading ? "正在加载运行日志…" : "暂无事件。启用一个插件，看看这里会发生什么。"}
            </div>
          ) : (
            <ol className="event-list">
              {events.slice(0, 30).map((event, index) => (
                <li key={`${event.time}-${index}`}>
                  <time dateTime={event.time}>{eventTime(event.time)}</time>
                  <span className="event-dot" />
                  <span>{event.message}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </>
  );
}
