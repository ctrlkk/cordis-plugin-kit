import { sourcePluginUpdateEvent } from "cordis-plugin-sdk/artifacts";
import type { ClientPlugin } from "cordis-plugin-sdk/client";
import type { PluginInfo } from "cordis-plugin-sdk/protocol";
import type { ClientModuleLoader, PreparedModule } from "./module-loader.ts";

interface SourceEntry {
  load(): Promise<ClientPlugin>;
}

export class SourceModuleLoader implements ClientModuleLoader {
  subscribe(listener: (id: string) => void) {
    const onUpdate = (event: Event) => listener((event as CustomEvent<string>).detail);
    window.addEventListener(sourcePluginUpdateEvent, onUpdate);
    return () => window.removeEventListener(sourcePluginUpdateEvent, onUpdate);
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
