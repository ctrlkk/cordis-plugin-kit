import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import { Glyph } from "../components.tsx";
import type { ClientRuntime, ClientState } from "../runtime/runtime.ts";
import { Slot } from "../runtime/slots.tsx";
import type { PendingAction, PluginAction } from "../runtime/use-plugin-host.ts";

export function PluginPage({
  runtime,
  selected,
  selectedClient,
  loading,
  pending,
  runAction,
  navigate,
}: {
  runtime: ClientRuntime;
  selected: PluginInfo;
  selectedClient?: ClientState;
  loading: boolean;
  pending: PendingAction;
  runAction: (plugin: PluginInfo, action: PluginAction) => Promise<void>;
  navigate: (id: string | null) => void;
}) {
  const busy = pending !== null;

  return (
    <section className="plugin-content" aria-label={`${selected.name}插件页面`}>
      {selected.error && (
        <div className="alert" role="alert">
          后端错误：{selected.error}
        </div>
      )}
      {selected.clientBuildError && (
        <div className="alert" role="alert">
          <span>
            前端编译失败{selectedClient?.state === "ACTIVE" ? "，旧版仍在运行" : ""}：{selected.clientBuildError}
          </span>
        </div>
      )}
      {selectedClient?.updateError && (
        <div className="alert" role="alert">
          <span>
            前端更新失败{selectedClient.state === "ACTIVE" ? "，旧版仍在运行" : ""}：{selectedClient.updateError}
          </span>
          <button
            type="button"
            className="text-button"
            disabled={loading || busy || !selected.enabled}
            onClick={() => void runAction(selected, "reload")}
          >
            重试更新
          </button>
        </div>
      )}
      {selectedClient?.error && (
        <div className="alert" role="alert">
          前端错误：{selectedClient.error}
        </div>
      )}
      {pending && pending !== "rescan" && pending.id === selected.id ? (
        <div className="empty-state" aria-live="polite">
          <span className="spinner" />
          <p>正在调整插件生命周期…</p>
        </div>
      ) : selected.enabled && (selectedClient?.state === "ACTIVE" || selected.state === "ACTIVE") ? (
        selectedClient?.state === "ACTIVE" ? (
          <Slot
            store={runtime.slots}
            name="main"
            owner={selected.id}
            meta={selected}
            selectedId={selected.id}
            navigate={navigate}
          />
        ) : selectedClient?.state === "FAILED" ? (
          <div className="empty-state">
            <span className="empty-symbol">!</span>
            <h2>前端插件激活失败</h2>
            <p className="muted">后端仍可正常运行。请检查前端错误，点击「重新加载」重试。</p>
          </div>
        ) : selected.clientBuildError ? (
          <div className="empty-state">
            <span className="empty-symbol">!</span>
            <h2>前端编译失败</h2>
            <p className="muted">请修复前端源码，编译成功后会自动更新。</p>
          </div>
        ) : selectedClient?.state === "PENDING" ? (
          <div className="empty-state">
            <h2>等待前端服务依赖</h2>
            <p className="muted">依赖满足后，Cordis 会自动激活插件，无需重新加载。</p>
          </div>
        ) : !selected.hasFrontend ? (
          <div className="empty-state">
            <span className="empty-symbol">
              <Glyph kind="plugin" />
            </span>
            <h2>此插件仅在宿主后端运行</h2>
            <p className="muted">
              它没有前端页面，API 已挂载到 /api/plugins/{selected.id}
              ，供其他插件或外部服务调用。
            </p>
          </div>
        ) : (
          <div className="empty-state" aria-live="polite">
            <span className="spinner" />
            <p>正在激活前端插件…</p>
          </div>
        )
      ) : selected.enabled && selected.clientBuildError ? (
        <div className="empty-state">
          <span className="empty-symbol">!</span>
          <h2>前端编译失败</h2>
          <p className="muted">请修复前端源码，编译成功后会自动更新。</p>
        </div>
      ) : selected.enabled ? (
        <div className="empty-state">
          <span className="empty-symbol">{selected.state === "FAILED" ? "!" : <Glyph kind="plugin" />}</span>
          <h2>{selected.state === "FAILED" ? "插件启动失败" : "插件尚未就绪"}</h2>
          <p className="muted">
            当前状态：{selected.state}
            <br />
            {selected.state === "FAILED"
              ? "请检查运行日志，或点击「重新加载」重试。"
              : "页面将在插件进入 ACTIVE 状态后自动加载。"}
          </p>
        </div>
      ) : (
        <div className="empty-state disabled-plugin">
          <span className="empty-symbol">
            <Glyph kind="plugin" />
          </span>
          <span className="eyebrow">READY WHEN YOU ARE</span>
          <h2>此插件尚未启用</h2>
          <p className="muted">
            启用后，插件页面会自动加载到这里。
            <br />
            停用插件会释放其服务，并卸载当前页面。
          </p>
          <button className="button" type="button" disabled={busy} onClick={() => void runAction(selected, "enable")}>
            {busy ? "正在处理…" : "启用插件"}
          </button>
        </div>
      )}
    </section>
  );
}
