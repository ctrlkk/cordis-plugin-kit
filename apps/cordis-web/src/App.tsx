import { useState } from "react";
import type { ClientRuntime } from "./runtime/runtime.ts";
import { Slot } from "./runtime/slots.tsx";
import { usePluginHost } from "./runtime/use-plugin-host.ts";
import { FrontendStatus, Glyph, Status } from "./components.tsx";
import { Overview } from "./pages/overview.tsx";
import { PluginPage } from "./pages/plugin-page.tsx";

export default function App({ runtime }: { runtime: ClientRuntime }) {
  const {
    plugins,
    events,
    clients,
    loading,
    pending,
    listError,
    runtimeError,
    eventError,
    liveError,
    actionError,
    refresh,
    rescan,
    runAction,
    clearActionError,
  } = usePluginHost(runtime);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  function select(id: string | null) {
    setSelectedId(id);
    clearActionError();
  }

  const selected = plugins.find((plugin) => plugin.id === selectedId);
  const selectedClient = clients.find((client) => client.id === selectedId);
  const frontendActiveCount = clients.filter((client) => client.state === "ACTIVE").length;
  const busy = pending !== null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" type="button" onClick={() => select(null)}>
          Cordis Playground
        </button>
        <nav className="navigation" aria-label="主导航">
          <button
            type="button"
            className={`nav-item overview-link ${selectedId === null ? "active" : ""}`}
            onClick={() => select(null)}
            aria-current={selectedId === null ? "page" : undefined}
          >
            <span>工作台总览</span>
            <span className="nav-count">{plugins.length}</span>
          </button>
          <div className="nav-section-label">
            插件入口 <span>{frontendActiveCount} 个已激活</span>
          </div>
          <div className="sidebar-slots">
            <Slot store={runtime.slots} name="sidebar" selectedId={selectedId} navigate={select} />
          </div>
          {frontendActiveCount === 0 && (
            <p className="sidebar-empty">{loading ? "正在激活插件…" : "暂无已激活入口，请从总览管理插件。"}</p>
          )}
        </nav>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">{selectedId === null ? "总览" : (selected?.name ?? "插件")}</div>
          <div className="topbar-meta">
            <span className="live-dot" />
            SSE 实时同步
          </div>
        </header>
        <main className="main-content">
          <div className="page-heading host-heading">
            <div>
              <h1>{selectedId === null ? "工作台总览" : (selected?.name ?? "插件未找到")}</h1>
              {selectedId !== null && (
                <p className="muted">{selected?.description ?? "此插件可能已从目录中移除，请返回总览查看。"}</p>
              )}
            </div>
            {selectedId === null ? (
              <button
                className="button secondary"
                type="button"
                onClick={() => void rescan()}
                disabled={busy || loading}
              >
                <Glyph kind="refresh" />
                {pending === "rescan" ? "正在扫描…" : "重新扫描目录"}
              </button>
            ) : selected ? (
              <div className="inline-actions plugin-controls">
                <Status plugin={selected} />
                <FrontendStatus plugin={selected} client={selectedClient} />
                <button
                  className={`button ${selected.enabled ? "secondary" : ""}`}
                  type="button"
                  disabled={busy}
                  onClick={() => void runAction(selected, selected.enabled ? "disable" : "enable")}
                >
                  {pending && pending !== "rescan" && pending.id === selected.id && pending.action !== "reload"
                    ? "处理中…"
                    : selected.enabled
                      ? "停用插件"
                      : "启用插件"}
                </button>
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy || !selected.enabled}
                  onClick={() => void runAction(selected, "reload")}
                >
                  <Glyph kind="refresh" />
                  {pending && pending !== "rescan" && pending.action === "reload" ? "重新加载中…" : "重新加载"}
                </button>
              </div>
            ) : (
              <button type="button" className="button secondary" onClick={() => select(null)}>
                返回总览
              </button>
            )}
          </div>

          {liveError && (
            <div className="alert" role="alert">
              {liveError}
            </div>
          )}
          {listError && (
            <div className="alert" role="alert">
              <span>插件列表同步失败：{listError}</span>
              <button
                type="button"
                className="text-button"
                disabled={loading || busy}
                onClick={() => void refresh(true)}
              >
                {loading ? "重试中…" : "重试"}
              </button>
            </div>
          )}
          {actionError && (
            <div className="alert" role="alert">
              操作失败：{actionError}
            </div>
          )}
          {runtimeError && (
            <div className="alert" role="alert">
              前端生命周期同步失败：{runtimeError}
            </div>
          )}
          {loading && plugins.length > 0 && (
            <p className="sync-hint" aria-live="polite">
              正在刷新插件列表…
            </p>
          )}

          {selectedId === null ? (
            <Overview
              runtime={runtime}
              plugins={plugins}
              clients={clients}
              events={events}
              loading={loading}
              busy={busy}
              eventError={eventError}
              refresh={refresh}
              navigate={select}
            />
          ) : selected ? (
            <PluginPage
              runtime={runtime}
              selected={selected}
              selectedClient={selectedClient}
              loading={loading}
              pending={pending}
              runAction={runAction}
              navigate={select}
            />
          ) : loading ? (
            <div className="empty-state" aria-live="polite">
              正在获取插件信息…
            </div>
          ) : (
            <div className="empty-state">
              <h2>没有找到这个插件</h2>
              <p className="muted">请从左侧选择其他插件，或重新扫描插件目录。</p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
