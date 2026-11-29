import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import type { createPluginHost } from "./host/plugin-host.ts";

export const defaultDataDir = fileURLToPath(new URL("../../../.local/plugins/", import.meta.url));

export function serve(host: Awaited<ReturnType<typeof createPluginHost>>, port: number) {
  const server = createServer(getRequestListener(host.app.fetch));
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    void host.dispose().catch((error) => {
      process.exitCode = 1;
      console.error("插件宿主清理失败：", error);
    });
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  server.on("error", (error) => {
    process.exitCode = 1;
    host.logger.error("插件宿主监听失败", { event: "http.listen.failed", code: (error as NodeJS.ErrnoException).code });
    stop();
  });
  const hostname = process.env.CORDIS_SERVER_HOST ?? "127.0.0.1";
  server.listen(port, hostname, () => {
    const address = server.address();
    const urlHost = hostname.includes(":") ? `[${hostname}]` : hostname;
    host.logger.info(
      `插件宿主已启动：http://${urlHost}:${typeof address === "object" && address ? address.port : port}`,
    );
  });
}
