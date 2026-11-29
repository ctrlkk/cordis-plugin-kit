import type { SlotProps } from "cordis-plugin-sdk/client";

export function QQBotNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>QQ Bot</strong>
        <small>QQ 官方机器人渠道</small>
      </span>
    </button>
  );
}
