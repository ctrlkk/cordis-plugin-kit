import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import { Button, PageHeader } from "cordis-ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Glyph } from "./components.tsx";
import { Overview } from "./pages/overview.tsx";
import { PluginPage } from "./pages/plugin-page.tsx";
import type { ClientRuntime, ClientState } from "./runtime/runtime.ts";
import { type NavEntry, useSlotEntries } from "./runtime/slots.tsx";
import { usePluginHost } from "./runtime/use-plugin-host.ts";
import { useTheme } from "./theme.ts";

function pluginIdFromLocation() {
  const match = window.location.pathname.match(/^\/plugins\/(.+)$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    return null;
  }
}

function navDotClass(plugin: PluginInfo | undefined, client?: ClientState) {
  if (!plugin) return "nav-dot";
  const failed = plugin.state === "FAILED" || client?.state === "FAILED" || !!plugin.clientBuildError;
  if (failed) return "nav-dot is-failed";
  const running = plugin.enabled && (client?.state === "ACTIVE" || (!client && plugin.state === "ACTIVE"));
  return running ? "nav-dot is-ok" : "nav-dot";
}

interface SidebarItem {
  key: string;
  pluginId: string;
  label: string;
  description?: string;
}

/** 侧边栏只显示插件主动注册的导航条目；未注册的插件不出现，可从总览页管理和打开。 */
function sidebarItems(navEntries: readonly NavEntry[]): SidebarItem[] {
  return navEntries.map((nav) => ({
    key: nav.key,
    pluginId: nav.pluginId,
    label: nav.entry.label,
    description: nav.entry.description,
  }));
}

export default function App({ runtime }: { runtime: ClientRuntime }) {
  const host = usePluginHost(runtime);
  const { theme, toggle } = useTheme();
  const [selectedId, setSelectedId] = useState<string | null>(pluginIdFromLocation);
  useEffect(() => {
    const onPopState = () => setSelectedId(pluginIdFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigate(id: string | null) {
    const path = id === null ? "/" : `/plugins/${encodeURIComponent(id)}`;
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    setSelectedId(id);
    host.clearActionError();
  }

  const selected = host.plugins.find((plugin) => plugin.id === selectedId);
  const selectedClient = host.clients.find((client) => client.id === selectedId);
  const busy = host.pending !== null;
  const clientsById = new Map(host.clients.map((client) => [client.id, client]));
  const navEntries = useSyncExternalStore(runtime.nav.subscribe, runtime.nav.getSnapshot);
  const items = sidebarItems(navEntries);
  const pluginsById = new Map(host.plugins.map((plugin) => [plugin.id, plugin]));
  // 插件页渲染出来以后，页头由插件自己排版；宿主只在页面出不来（停用/失败/加载中）时兜底。
  const pageEntries = useSlotEntries(runtime.slots, "main", selectedId ?? undefined);
  const pluginPage = selectedClient?.state === "ACTIVE" && pageEntries.length > 0;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-block">
          <button className="brand" type="button" onClick={() => navigate(null)}>
            Cordis
          </button>
          <span className="brand-sub">插件工作台</span>
        </div>

        <nav className="navigation" aria-label="主导航">
          <button
            className={`nav-item ${selectedId === null ? "active" : ""}`}
            type="button"
            onClick={() => navigate(null)}
          >
            <Glyph kind="grid" size={15} />
            总览
          </button>

          <div className="nav-section-label">
            插件 <span>{items.length}</span>
          </div>
          {host.loading && items.length === 0 ? (
            <div className="sidebar-empty">正在加载…</div>
          ) : items.length === 0 ? (
            <div className="sidebar-empty">插件注册导航后会显示在这里，可从总览页管理和打开插件。</div>
          ) : (
            items.map((item) => (
              <button
                key={item.key}
                className={`nav-item plugin-link ${selectedId === item.pluginId ? "active" : ""}`}
                type="button"
                title={item.description}
                onClick={() => navigate(item.pluginId)}
              >
                <span className={navDotClass(pluginsById.get(item.pluginId), clientsById.get(item.pluginId))} />
                <span className="nav-plugin-copy">
                  <strong>{item.label}</strong>
                </span>
              </button>
            ))
          )}
        </nav>

        <div className="sidebar-footer">
          <button className="theme-toggle" type="button" onClick={toggle} aria-label="切换昼夜模式">
            <Glyph kind={theme === "dark" ? "sun" : "moon"} size={14} />
            {theme === "dark" ? "切换到亮色" : "切换到暗色"}
          </button>
        </div>
      </aside>

      <main className="workspace">
        <div className={`main-content ${selectedId !== null ? "is-plugin-page" : ""}`}>
          {pluginPage ? null : (
            <PageHeader
              title={selected?.name ?? (selectedId === null ? "Cordis Playground" : "404")}
              description={
                selected?.description ?? (selectedId === null ? "管理插件并查看插件页面。" : "此路由不存在。")
              }
              onBack={selectedId !== null ? () => navigate(null) : undefined}
              actions={
                selectedId === null ? (
                  <Button variant="secondary" onClick={() => void host.rescan()} disabled={busy || host.loading}>
                    {host.pending === "rescan" ? "正在扫描…" : "重新扫描"}
                  </Button>
                ) : undefined
              }
            />
          )}

          {host.liveError && (
            <div className="alert" role="alert">
              {host.liveError}
            </div>
          )}
          {host.listError && (
            <div className="alert" role="alert">
              <span>插件列表同步失败：{host.listError}</span>
              <button
                type="button"
                className="text-button"
                disabled={host.loading || busy}
                onClick={() => void host.refresh(true)}
              >
                重试
              </button>
            </div>
          )}
          {host.actionError && (
            <div className="alert" role="alert">
              操作失败：{host.actionError}
            </div>
          )}
          {host.runtimeError && (
            <div className="alert" role="alert">
              插件同步失败：{host.runtimeError}
            </div>
          )}

          {selectedId === null ? (
            <Overview
              plugins={host.plugins}
              clients={host.clients}
              loading={host.loading}
              busy={busy}
              pending={host.pending}
              refresh={host.refresh}
              navigate={navigate}
              runAction={host.runAction}
            />
          ) : selected ? (
            <PluginPage
              runtime={runtime}
              selected={selected}
              selectedClient={selectedClient}
              loading={host.loading}
              pending={host.pending}
              runAction={host.runAction}
              navigate={navigate}
            />
          ) : host.loading ? (
            <div className="empty-state" aria-live="polite">
              <span className="spinner" />
              <p>正在加载插件列表…</p>
            </div>
          ) : (
            <div className="empty-state" role="alert">
              <span className="empty-symbol">404</span>
              <h2>此路由不存在</h2>
              <p className="muted">
                插件「{selectedId}」不在当前宿主里：可能已被移除、尚未扫描到，或从未安装。
                <br />
                注册了导航的插件会出现在侧边栏，其余插件可在总览页管理和打开。
              </p>
              <button className="button" type="button" onClick={() => navigate(null)}>
                返回总览
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
