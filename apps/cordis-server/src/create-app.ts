import { serveStatic } from "@hono/node-server/serve-static";
import { join } from "node:path";
import { createPluginHost } from "./host/plugin-host.ts";
import type { ArtifactHostOptions } from "./host/types.ts";

/** 应用只组装运行能力；构建产物由启动方提供。 */
export async function createApp(options: ArtifactHostOptions) {
  const host = await createPluginHost(options);
  if (options.webDir) {
    host.app.use("*", serveStatic({ root: options.webDir }));
    host.app.get("*", serveStatic({ path: join(options.webDir, "index.html") }));
  }
  return host;
}
