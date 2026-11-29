import type { RootPluginMount } from "cordis-plugin-sdk/client";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import faviconUrl from "./favicon.svg?url";
import { createClientRuntime } from "./runtime/runtime.ts";
import { initializeTheme } from "./theme.ts";

export const mount: RootPluginMount = async (root) => {
  document.title = "Cordis · 插件工作台";
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.type = "image/svg+xml";
  icon.href = faviconUrl;
  document.head.append(icon);

  // 先设置主题，再启用 CSS 和渲染界面。
  initializeTheme();
  await import("./style.css");

  const source = import.meta.env.DEV ? await import("./runtime/source-loader.ts") : undefined;
  const runtime = await createClientRuntime(source ? new source.SourceModuleLoader() : undefined);
  const view = createRoot(root);
  view.render(<App runtime={runtime} />);

  window.addEventListener("pagehide", function dispose(event) {
    // 从往返缓存恢复时不会重新执行入口。
    if (event.persisted) return;
    window.removeEventListener("pagehide", dispose);
    view.unmount();
    void runtime.dispose().catch((error) => console.error("插件运行时清理失败：", error));
  });
};
