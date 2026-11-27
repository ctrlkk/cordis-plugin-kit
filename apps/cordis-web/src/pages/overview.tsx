import type { ClientState } from "../runtime/runtime.ts";
import type { PendingAction, PluginAction } from "../runtime/use-plugin-host.ts";
import type { PluginInfo } from "cordis-plugin-sdk/protocol";

export function Overview({
  plugins,
  clients,
  loading,
  busy,
  pending,
  refresh,
  navigate,
  runAction,
}: {
  plugins: PluginInfo[];
  clients: readonly ClientState[];
  loading: boolean;
  busy: boolean;
  pending: PendingAction;
  refresh: (showLoading?: boolean) => Promise<void>;
  navigate: (id: string | null) => void;
  runAction: (plugin: PluginInfo, action: PluginAction) => Promise<void>;
}) {
  const clientsById = new Map(clients.map((client) => [client.id, client]));

  return (
    <section aria-labelledby="plugins-heading">
      <div className="section-heading">
        <h2 id="plugins-heading">插件 <span>{plugins.length}</span></h2>
        <button
          type="button"
          className="text-button"
          disabled={loading || busy}
          onClick={() => void refresh(true)}
        >
          {loading ? "刷新中…" : "刷新"}
        </button>
      </div>
      {loading && plugins.length === 0 ? (
        <div className="empty-state" aria-live="polite">正在加载插件…</div>
      ) : plugins.length === 0 ? (
        <div className="empty-state">
          <h3>还没有插件</h3>
          <p className="muted">将插件放入插件目录，然后重新扫描。</p>
        </div>
      ) : (
        <ul className="plugin-list">
          {plugins.map((plugin) => {
            const client = clientsById.get(plugin.id);
            const isPending = pending !== null && pending !== "rescan" && pending.id === plugin.id;
            const error = plugin.error ?? plugin.clientBuildError ?? client?.error ?? client?.updateError;
            return (
              <li className="plugin-row" key={plugin.id}>
                <div className="plugin-info">
                  <h3>{plugin.name}</h3>
                  <p className="plugin-description">{plugin.description}</p>
                  <span className="plugin-summary">
                    {plugin.enabled ? "已启用" : "已停用"}
                    {plugin.enabled && ` · ${client?.state === "ACTIVE" ? "前端已就绪" : plugin.state}`}
                  </span>
                  {error && <p className="error plugin-error">{error}</p>}
                </div>
                <div className="plugin-row-actions">
                  {plugin.enabled && (
                    <button className="text-button" type="button" onClick={() => navigate(plugin.id)}>
                      打开
                    </button>
                  )}
                  <button
                    className={`button ${plugin.enabled ? "secondary" : ""}`}
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(plugin, plugin.enabled ? "disable" : "enable")}
                  >
                    {isPending ? "处理中…" : plugin.enabled ? "停用" : "启用"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
