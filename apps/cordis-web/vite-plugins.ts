import { readFile } from "node:fs/promises";
import { basename, relative } from "node:path";
import {
  pluginFrontendSourceEntry,
  sourcePluginEntryPrefix,
  sourcePluginUpdateEvent,
} from "cordis-plugin-sdk/artifacts";
import { compilePluginCss } from "cordis-plugin-sdk/build/css";
import { normalizePath, type Plugin } from "vite";

const sourceEntry = new RegExp(`^${sourcePluginEntryPrefix}([a-z][a-z0-9-]*)\\.js$`);
const moduleQuery = "?raw&cordis-plugin-css";
const cssSuffix = ".css?inline&cordis-plugin-css";

export function pluginStyles(pluginsDir: string): Plugin {
  const compile = async (path: string) => compilePluginCss(relative(pluginsDir, path), await readFile(path));

  return {
    name: "cordis-plugin-css-modules",
    enforce: "pre",
    apply: "serve",
    async resolveId(source, importer, options) {
      const suffix = source.endsWith(".module.css?plugin")
        ? "?plugin"
        : source.endsWith(`.module.css${cssSuffix}`)
          ? cssSuffix
          : undefined;
      if (!suffix) return;
      const file = await this.resolve(source.slice(0, -suffix.length), importer, options);
      if (!file) return;
      return file.id + (suffix === "?plugin" ? moduleQuery : cssSuffix);
    },
    async load(id) {
      if (id.endsWith(`.module.css${moduleQuery}`)) {
        const path = id.slice(0, -moduleQuery.length);
        const { classes } = await compile(path);
        // Vite reparses the generated CSS as a plain inline stylesheet, including its asset URLs.
        return `export default ${JSON.stringify(classes)};
export { default as styles } from ${JSON.stringify(`./${basename(path)}${cssSuffix}`)};`;
      }
      if (id.endsWith(`.module.css${cssSuffix}`)) {
        return (await compile(id.slice(0, -cssSuffix.length))).css;
      }
    },
    hotUpdate({ file, modules }) {
      if (!file.endsWith(".module.css")) return;
      const css = this.environment.moduleGraph.getModuleById(`${file}${cssSuffix}`);
      if (css) return [...modules, css];
    },
  };
}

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
