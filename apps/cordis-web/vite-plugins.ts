import {
  pluginFrontendSourceEntry,
  sourcePluginEntryPrefix,
  sourcePluginUpdateEvent,
} from "cordis-plugin-sdk/artifacts";
import { normalizePath, type Plugin } from "vite";

const sourceEntry = new RegExp(`^${sourcePluginEntryPrefix}([a-z][a-z0-9-]*)\\.js$`);

export function sourcePlugins(pluginsDir: string): Plugin {
  return {
    name: "playground-source-plugins",
    apply: "serve",
    config: () => ({
      resolve: {
        alias: {
          "@plugins": normalizePath(pluginsDir).replace(/\/$/, ""),
        },
      },
    }),
    resolveId(id) {
      if (sourceEntry.test(id)) return `\0${id}`;
    },
    load(id) {
      if (!id.startsWith("\0")) return;
      const plugin = sourceEntry.exec(id.slice(1))?.[1];
      if (!plugin) return;
      const frontend = JSON.stringify(`@plugins/${plugin}/client/${pluginFrontendSourceEntry}`);
      // 先安装 HMR 边界，再按需执行插件。初次加载报错时，修复源码后也能重试。
      return `
        let loadFrontend = () => import(${frontend});
        export const load = () => loadFrontend();
        if (import.meta.hot) {
          import.meta.hot.accept(${frontend}, (module) => {
            if (!module) return;
            loadFrontend = () => Promise.resolve(module);
            window.dispatchEvent(new CustomEvent(${JSON.stringify(sourcePluginUpdateEvent)}, {
              detail: ${JSON.stringify(plugin)},
            }));
          });
        }
      `;
    },
  };
}
