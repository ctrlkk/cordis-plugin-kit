import type { SlotProps } from "cordis-plugin-sdk/client";

export function NotesNavigation({ pluginId, selectedId, navigate }: SlotProps) {
  return (
    <button
      type="button"
      className={`nav-item plugin-link ${selectedId === pluginId ? "active" : ""}`}
      onClick={() => navigate(pluginId)}
      aria-current={selectedId === pluginId ? "page" : undefined}
    >
      <span className="nav-dot is-enabled" />
      <span className="nav-plugin-copy">
        <strong>中文便签</strong>
        <small>记录想法，本地持久保存</small>
      </span>
    </button>
  );
}
