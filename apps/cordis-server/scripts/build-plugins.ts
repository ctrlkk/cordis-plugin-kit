import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientArtifactFile, pluginBackendSourceEntry, pluginFrontendSourceEntry } from "cordis-plugin-sdk/artifacts";
import { buildPluginClient } from "./client-build.ts";
import { buildPluginBackend, pluginDirectories, publishPluginManifest, readPluginSource } from "./plugin-build.ts";

const pluginsDir = fileURLToPath(new URL("../../../plugins/", import.meta.url));
const outDir = fileURLToPath(new URL("../dist/plugins/", import.meta.url));
const args = process.argv.slice(2);
let part: "client" | "server" | undefined;
const partIndex = args.indexOf("--part");
if (partIndex >= 0) {
  const value = args[partIndex + 1];
  if (value !== "client" && value !== "server") throw new Error("--part 必须是 client 或 server");
  part = value;
  args.splice(partIndex, 2);
}
if (args.length > 1) throw new Error("用法：pnpm plugin:build [插件 id] [--part client|server]");
const ids = args.length ? [args[0]!] : await pluginDirectories(pluginsDir);
let failed = false;

for (const id of ids) {
  try {
    const source = await readPluginSource(pluginsDir, id);
    const target = join(outDir, id);
    const options = {
      id,
      clientDirectory: source.clientDirectory,
      serverDirectory: source.serverDirectory,
      outDir: target,
    };
    if (part === "client") {
      if (!source.hasFrontend) throw new Error(`插件 ${id} 没有前端（缺少 client/${pluginFrontendSourceEntry}）`);
      const client = await buildPluginClient(options);
      if (client.error) throw new Error(client.error);
    } else if (part === "server") {
      if (!source.hasBackend) throw new Error(`插件 ${id} 没有后端（缺少 server/${pluginBackendSourceEntry}）`);
      await buildPluginBackend(options);
    } else {
      // 只构建存在的侧别；缺失的一侧不参与 Promise.allSettled。
      const [client, backend] = await Promise.allSettled([
        source.hasFrontend ? buildPluginClient(options) : Promise.resolve({ revision: "", error: undefined }),
        source.hasBackend ? buildPluginBackend(options) : Promise.resolve(),
      ]);
      if (client.status === "rejected") throw client.reason;
      if (backend.status === "rejected") throw backend.reason;
      if (client.value.error) throw new Error(client.value.error);
    }
    // 存在的侧别产物全部就绪即发布清单；可选侧不阻塞发布。
    const [backendReady, clientReady] = await Promise.all([
      source.hasBackend
        ? access(join(target, "backend.js")).then(
            () => true,
            () => false,
          )
        : true,
      source.hasFrontend
        ? access(join(target, clientArtifactFile)).then(
            () => true,
            () => false,
          )
        : true,
    ]);
    if (backendReady && clientReady) await publishPluginManifest(source, target);
    console.log(`已构建插件 ${id}${part ? `（${part}）` : ""}`);
  } catch (error) {
    failed = true;
    console.error(`插件 ${id} 构建失败：${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failed) process.exitCode = 1;
