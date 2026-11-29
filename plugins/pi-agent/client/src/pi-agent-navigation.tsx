import type { SlotProps } from "cordis-plugin-sdk/client";

export function PiAgentNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>Pi Agent</strong>
        <small>对话 Agent</small>
      </span>
    </button>
  );
}
