import { fileURLToPath } from "node:url";
import { sourcePluginEntryPrefix } from "cordis-plugin-sdk/artifacts";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { createRunnableDevEnvironment, createServer, isRunnableDevEnvironment, normalizePath } from "vite";
import { createPluginHost } from "./host/plugin-host.ts";
import { defaultDataDir, serve } from "./http.ts";

const pluginsDir = fileURLToPath(new URL("../../../plugins/", import.meta.url));
// 只使用服务端模块运行器；HTTP 由 Hono 独立监听。
const vite = await createServer({
  root: pluginsDir,
  configFile: false,
  appType: "custom",
  server: { middlewareMode: true, ws: false },
  optimizeDeps: { noDiscovery: true },
  environments: {
    ssr: {
      dev: {
        createEnvironment: (name, config) => createRunnableDevEnvironment(name, config, { hot: false }),
      },
    },
  },
});

try {
  const environment = vite.environments.ssr;
  if (!environment || !isRunnableDevEnvironment(environment)) {
    throw new Error("插件后端需要可运行的 Vite 服务端模块环境");
  }
  const host = await createPluginHost({
    pluginsDir,
    dataDir: defaultDataDir,
    source: {
      frontendUrl: (id) => `${sourcePluginEntryPrefix}${id}.js`,
      async loadBackend(file) {
        // 手动重载时重新执行插件入口和本地依赖。
        environment.runner.clearCache();
        const module = (await environment.runner.import(normalizePath(file))) as { default: BackendPlugin };
        return module.default;
      },
    },
  });
  serve(
    {
      app: host.app,
      logger: host.logger,
      root: host.root,
      async dispose() {
        try {
          await host.dispose();
        } finally {
          await vite.close();
        }
      },
    },
    Number(process.env.CORDIS_SERVER_PORT ?? 5179),
  );
} catch (error) {
  await vite.close();
  throw error;
}
