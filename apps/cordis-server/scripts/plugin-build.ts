import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type BuildOptions, type BuildResult, build, formatMessages } from "esbuild";

export interface PluginSource {
  id: string;
  directory: string;
  clientDirectory: string;
  serverDirectory: string;
  manifest: string;
}

export interface PluginBuildOptions {
  id: string;
  clientDirectory: string;
  serverDirectory: string;
  /** 插件产物目录，包含 backend.js、client.json 和 public/。 */
  outDir: string;
}

export const pluginIdPattern = /^[a-z][a-z0-9-]*$/;

export async function pluginDirectories(pluginsDir: string) {
  return (await readdir(pluginsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && pluginIdPattern.test(entry.name))
    .map((entry) => entry.name);
}

export async function readPluginSource(pluginsDir: string, id: string): Promise<PluginSource> {
  if (!pluginIdPattern.test(id)) throw new Error(`无效的插件 id：${id}`);
  const directory = resolve(pluginsDir, id);
  const manifest = await readFile(join(directory, "plugin.json"), "utf8");
  const parsed: unknown = JSON.parse(manifest);
  if (!parsed || typeof parsed !== "object" || !("id" in parsed) || parsed.id !== id) {
    throw new Error(`${id} 的目录名必须与插件 id 相同`);
  }
  return {
    id,
    directory,
    clientDirectory: join(directory, "client"),
    serverDirectory: join(directory, "server"),
    manifest,
  };
}

/** 同目录 rename 是发布边界，读取者不会见到写了一半的 JSON 或后端入口。 */
export async function atomicWrite(file: string, contents: string | Uint8Array) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function buildErrorMessage(result: BuildResult) {
  return (await formatMessages(result.errors, { kind: "error", color: false })).join("\n").trim();
}

export function backendBuildOptions(options: PluginBuildOptions): BuildOptions {
  return {
    absWorkingDir: resolve(options.serverDirectory),
    entryPoints: ["./backend.ts"],
    outfile: join(resolve(options.outDir), "backend.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    target: "node24",
    sourcemap: true,
    write: false,
    logLevel: "silent",
  };
}

export async function publishBackend(result: BuildResult) {
  if (result.errors.length) throw new Error(await buildErrorMessage(result));
  // 入口最后替换；失败时至少保留上一次可执行的后端。
  const files = result.outputFiles ?? [];
  for (const file of [...files].sort((a, b) => Number(a.path.endsWith(".js")) - Number(b.path.endsWith(".js")))) {
    await atomicWrite(file.path, file.contents);
  }
}

export async function buildPluginBackend(options: PluginBuildOptions) {
  await publishBackend(await build(backendBuildOptions(options)));
}

export async function publishPluginManifest(source: PluginSource, outDir: string) {
  await atomicWrite(join(outDir, "plugin.json"), source.manifest);
}
