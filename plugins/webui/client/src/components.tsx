import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import type { ClientState } from "./runtime/runtime.ts";

export function Glyph({
  kind,
  size = 20,
}: {
  kind: "grid" | "plugin" | "refresh" | "arrow" | "sun" | "moon";
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      {kind === "grid" && (
        <>
          <rect x="3.5" y="3.5" width="6" height="6" rx="1.5" />
          <rect x="14.5" y="3.5" width="6" height="6" rx="1.5" />
          <rect x="3.5" y="14.5" width="6" height="6" rx="1.5" />
          <rect x="14.5" y="14.5" width="6" height="6" rx="1.5" />
        </>
      )}
      {kind === "plugin" && (
        <>
          <rect x="5" y="8" width="14" height="12" rx="3" />
          <path d="M9 8V3m6 5V3m-3 17v3M9 13h6" />
        </>
      )}
      {kind === "refresh" && <path d="M20 7v5h-5M4 17v-5h5M6.2 7a7 7 0 0 1 11.6-1L20 9M4 15l2.2 3A7 7 0 0 0 17.8 17" />}
      {kind === "arrow" && <path d="M5 12h14m-5-5 5 5-5 5" />}
      {kind === "sun" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.6 4.6l2.1 2.1m10.6 10.6 2.1 2.1M19.4 4.6l-2.1 2.1M6.7 17.3l-2.1 2.1" />
        </>
      )}
      {kind === "moon" && <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5" />}
    </svg>
  );
}

export function Status({ plugin }: { plugin: PluginInfo }) {
  const active = plugin.state === "ACTIVE";
  const failed = plugin.state === "FAILED";
  return (
    <span className={`status ${active ? "is-enabled" : ""} ${failed ? "is-failed" : ""}`}>
      <i />
      后端 · {!plugin.enabled ? "已停用" : failed ? "启动失败" : active ? "运行中" : "等待依赖"}
    </span>
  );
}

export function FrontendStatus({ plugin, client }: { plugin: PluginInfo; client?: ClientState }) {
  const active = client?.state === "ACTIVE";
  const failed = client?.state === "FAILED" || !!plugin.clientBuildError || !!client?.updateError;
  const label = plugin.clientBuildError
    ? active
      ? "编译失败 · 旧版运行"
      : "编译失败"
    : client?.updateError
      ? active
        ? "更新失败 · 旧版运行"
        : "更新失败"
      : active
        ? "已激活"
        : client?.state === "FAILED"
          ? "激活失败"
          : !plugin.enabled
            ? "已卸载"
            : plugin.state !== "ACTIVE"
              ? "等待后端"
              : client?.state === "LOADING" || !client
                ? "加载中"
                : client.state === "PENDING"
                  ? "等待依赖"
                  : client.state;
  return (
    <span className={`status frontend-status ${active ? "is-enabled" : ""} ${failed ? "is-failed" : ""}`}>
      <i />
      前端 · {label}
    </span>
  );
}
