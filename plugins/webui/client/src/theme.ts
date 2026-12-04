import { useCallback, useEffect, useState } from "react";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "cordis-theme";
const SYSTEM_DARK = "(prefers-color-scheme: dark)";

function storedTheme(): ThemeMode | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // localStorage 不可用时始终跟随系统。
  }
  return null;
}

function systemTheme(): ThemeMode {
  return window.matchMedia(SYSTEM_DARK).matches ? "dark" : "light";
}

/**
 * 锁定主题：设置 data-theme 覆盖原生 color-scheme，并接管浏览器工具栏颜色。
 * 跟随系统时不调用此函数——无属性状态下一切由原生媒体查询驱动。
 */
function pinTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"][media]').forEach((meta) => {
    meta.remove();
  });
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.append(meta);
  }
  meta.content = mode === "dark" ? "#101112" : "#ffffff";
}

/** 模块加载时恢复持久化选择；无持久化选择则保持无属性状态，首帧由原生媒体查询决定。 */
export function initializeTheme() {
  const stored = storedTheme();
  if (stored) pinTheme(stored);
}

function effectiveTheme(): ThemeMode {
  const pinned = document.documentElement.dataset.theme;
  if (pinned === "light" || pinned === "dark") return pinned;
  return systemTheme();
}

/** 用户手动锁定过主题后不再跟随系统变化；未锁定时由原生媒体查询实时生效。 */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(effectiveTheme);

  useEffect(() => {
    const media = window.matchMedia(SYSTEM_DARK);
    const onChange = (event: MediaQueryListEvent) => {
      if (document.documentElement.dataset.theme) return;
      setTheme(event.matches ? "dark" : "light");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: ThemeMode = current === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // 持久化失败只影响下次访问，本次切换仍然生效。
      }
      pinTheme(next);
      return next;
    });
  }, []);

  return { theme, toggle };
}
