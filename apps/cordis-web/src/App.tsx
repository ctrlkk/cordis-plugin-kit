import { useEffect, useState } from "react";
import type { ClientRuntime } from "./runtime/runtime.ts";
import { usePluginHost } from "./runtime/use-plugin-host.ts";
import { Overview } from "./pages/overview.tsx";
import { PluginPage } from "./pages/plugin-page.tsx";

function pluginIdFromLocation() {
  const match = window.location.pathname.match(/^\/plugins\/(.+)$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    return null;
  }
}

export default function App({ runtime }: { runtime: ClientRuntime }) {
  const host = usePluginHost(runtime);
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

  return (
    <main className="main-content simple-workbench">
      <header className="page-heading">
        <div>
          {selectedId !== null && (
            <button className="text-button" type="button" onClick={() => navigate(null)}>
              ← 返回插件列表
            </button>
          )}
          <h1>{selected?.name ?? (selectedId === null ? "Cordis Playground" : "插件未找到")}</h1>
          <p className="muted">
            {selected?.description ?? (selectedId === null ? "管理插件并查看插件页面。" : "这个插件可能已被移除。")}
          </p>
        </div>
        {selectedId === null && (
          <button
            className="button secondary"
            type="button"
            onClick={() => void host.rescan()}
            disabled={busy || host.loading}
          >
            {host.pending === "rescan" ? "正在扫描…" : "重新扫描"}
          </button>
        )}
      </header>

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
      ) : (
        <div className="empty-state">
          <p>插件列表中没有找到此插件。</p>
          <button className="text-button" type="button" onClick={() => navigate(null)}>
            返回插件列表
          </button>
        </div>
      )}
    </main>
  );
}
