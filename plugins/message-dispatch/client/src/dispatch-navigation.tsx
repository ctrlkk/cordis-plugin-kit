import type { SlotProps } from "cordis-plugin-sdk/client";

export function DispatchNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>消息调度</strong>
        <small>按会话合并消息，交给 Agent</small>
      </span>
    </button>
  );
}
