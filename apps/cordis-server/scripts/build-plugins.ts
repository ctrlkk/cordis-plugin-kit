import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientArtifactFile } from "cordis-plugin-sdk/artifacts";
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
      const client = await buildPluginClient(options);
      if (client.error) throw new Error(client.error);
    } else if (part === "server") {
      await buildPluginBackend(options);
    } else {
      const [client, backend] = await Promise.allSettled([buildPluginClient(options), buildPluginBackend(options)]);
      if (client.status === "rejected") throw client.reason;
      if (backend.status === "rejected") throw backend.reason;
      if (client.value.error) throw new Error(client.value.error);
    }
    // 单独构建一侧时，只有另一侧的产物也存在才发布完整插件清单。
    const ready = await Promise.all([
      access(join(target, "backend.js")).then(
        () => true,
        () => false,
      ),
      access(join(target, clientArtifactFile)).then(
        () => true,
        () => false,
      ),
    ]);
    if (ready.every(Boolean)) await publishPluginManifest(source, target);
    console.log(`已构建插件 ${id}${part ? `（${part}）` : ""}`);
  } catch (error) {
    failed = true;
    console.error(`插件 ${id} 构建失败：${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failed) process.exitCode = 1;
