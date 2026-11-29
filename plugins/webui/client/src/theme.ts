import { useCallback, useEffect, useState } from "react";

export type ThemeMode = "light" | "dark";

const STORAGE_KEY = "cordis-theme";
const SYSTEM_THEME = "(prefers-color-scheme: dark)";

function storedTheme(): ThemeMode | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // localStorage 不可用时跟随系统。
  }
  return null;
}

function initialTheme(): ThemeMode {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function applyTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", mode === "dark" ? "#101112" : "#ffffff");
}

export function initializeTheme() {
  const color = document.createElement("meta");
  color.name = "theme-color";
  document.head.append(color);
  applyTheme(storedTheme() ?? (window.matchMedia(SYSTEM_THEME).matches ? "dark" : "light"));
}

/** 用户未手动选择过主题时，跟随系统偏好变化。 */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);

  useEffect(() => {
    const media = window.matchMedia(SYSTEM_THEME);
    const onChange = (event: MediaQueryListEvent) => {
      if (storedTheme() !== null) return;
      const next: ThemeMode = event.matches ? "dark" : "light";
      applyTheme(next);
      setTheme(next);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const toggle = useCallback(() => {
    setTheme((current) => {
      const next: ThemeMode = current === "dark" ? "light" : "dark";
      applyTheme(next);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // 持久化失败只影响下次访问的初始值，本次切换仍然生效。
      }
      return next;
    });
  }, []);

  return { theme, toggle };
}
