import type { ClientPlugin } from "cordis-plugin-sdk/client";
import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import type { ClientModuleLoader, PreparedModule } from "./module-loader.ts";

interface SourceEntry {
  load(): Promise<ClientPlugin>;
}

const listeners = new Set<(id: string) => void>();

/** Vite 的虚拟入口在收到新版模块后通知 Cordis 重建对应的 Fiber。 */
export function notifySourceUpdate(id: string) {
  for (const listener of listeners) listener(id);
}

export class SourceModuleLoader implements ClientModuleLoader {
  subscribe(listener: (id: string) => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async prefetch(info: PluginInfo): Promise<PreparedModule> {
    const entry: SourceEntry = await import(/* @vite-ignore */ info.frontendUrl);
    const plugin = await entry.load();
    if (typeof plugin.apply !== "function" || !Array.isArray(plugin.inject)) {
      throw new Error(`${info.id} 必须导出 inject 和 apply`);
    }

    let stylesheet: HTMLStyleElement | undefined;
    const dispose = () => stylesheet?.remove();
    return {
      activate() {
        if (plugin.styles) {
          stylesheet = document.createElement("style");
          stylesheet.dataset.plugin = info.id;
          stylesheet.textContent = plugin.styles;
          document.head.append(stylesheet);
        }
        return { plugin, dispose };
      },
      dispose,
    };
  }
}
