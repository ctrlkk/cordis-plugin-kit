import type { SlotProps } from "cordis-plugin-sdk/client";

export function OneBotNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>OneBot</strong>
        <small>QQ 机器人渠道</small>
      </span>
    </button>
  );
}
