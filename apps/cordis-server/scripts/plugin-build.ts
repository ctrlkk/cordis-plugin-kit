import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pluginBackendSourceEntry, pluginFrontendSourceEntry } from "cordis-plugin-sdk/artifacts";
import { type BuildOptions, type BuildResult, build, formatMessages } from "esbuild";

export interface PluginSource {
  id: string;
  directory: string;
  clientDirectory: string;
  serverDirectory: string;
  /** 两侧均可选，但至少存在一侧；构建与清单发布按侧别裁剪。 */
  hasBackend: boolean;
  hasFrontend: boolean;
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
  const ids: string[] = [];
  for (const entry of await readdir(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !pluginIdPattern.test(entry.name)) continue;
    try {
      // 与宿主发现规则一致：根插件等无普通插件清单的目录不参与构建。
      await access(join(pluginsDir, entry.name, "plugin.json"));
      ids.push(entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return ids;
}

export async function readPluginSource(pluginsDir: string, id: string): Promise<PluginSource> {
  if (!pluginIdPattern.test(id)) throw new Error(`无效的插件 id：${id}`);
  const directory = resolve(pluginsDir, id);
  const manifest = await readFile(join(directory, "plugin.json"), "utf8");
  const parsed: unknown = JSON.parse(manifest);
  if (!parsed || typeof parsed !== "object" || !("id" in parsed) || parsed.id !== id) {
    throw new Error(`${id} 的目录名必须与插件 id 相同`);
  }
  const [hasBackend, hasFrontend] = await Promise.all([
    access(join(directory, "server", pluginBackendSourceEntry)).then(
      () => true,
      () => false,
    ),
    access(join(directory, "client", pluginFrontendSourceEntry)).then(
      () => true,
      () => false,
    ),
  ]);
  if (!hasBackend && !hasFrontend) {
    throw new Error(
      `插件 ${id} 必须至少提供 server/${pluginBackendSourceEntry} 或 client/${pluginFrontendSourceEntry} 之一`,
    );
  }
  return {
    id,
    directory,
    clientDirectory: join(directory, "client"),
    serverDirectory: join(directory, "server"),
    hasBackend,
    hasFrontend,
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

async function backendBuildOptions(options: PluginBuildOptions) {
  const serverDirectory = resolve(options.serverDirectory);
  const manifest = await readFile(join(serverDirectory, "package.json"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  const pkg =
    manifest === undefined
      ? undefined
      : (JSON.parse(manifest) as {
          dependencies?: Record<string, string>;
          optionalDependencies?: Record<string, string>;
          peerDependencies?: Record<string, string>;
        });
  // 工作区源码打入产物，第三方依赖由插件自己的安装目录提供，保留原生模块和包内资源。
  const dependencies = Object.entries({ ...pkg?.dependencies, ...pkg?.optionalDependencies })
    .filter(([, version]) => !version.startsWith("workspace:"))
    .map(([name]) => name);
  const external = [...Object.keys(pkg?.peerDependencies ?? {}), ...dependencies];
  const buildOptions: BuildOptions = {
    absWorkingDir: serverDirectory,
    entryPoints: [`./${pluginBackendSourceEntry}`],
    outfile: join(resolve(options.outDir), "backend.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    ...(pkg ? { external } : { packages: "external" }),
    target: "node24",
    sourcemap: true,
    // 打进来的 workspace 依赖可能带有 CJS 模块，它们通过 require 加载 Node 内置模块；
    // ESM 产物没有 require，这里补一个，否则运行时会报 "Dynamic require of X is not supported"。
    banner: {
      js: 'import { createRequire as __pluginCreateRequire } from "node:module"; const require = __pluginCreateRequire(import.meta.url);',
    },
    write: false,
    logLevel: "silent",
  };
  return { buildOptions, dependencies };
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
  const { buildOptions, dependencies } = await backendBuildOptions(options);
  const result = await build(buildOptions);
  for (const name of dependencies) {
    if (!/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name)) throw new Error(`无效的插件依赖名：${name}`);
    const source = resolve(options.serverDirectory, "node_modules", name);
    const installed = await realpath(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!installed) continue;
    const link = join(options.outDir, "node_modules", name);
    await mkdir(dirname(link), { recursive: true });
    // 逐个包链接，保留 pnpm 的解析结果。整目录联接会让 Windows 误解析内部的相对链接。
    const windows = process.platform === "win32";
    const target = windows ? source : relative(dirname(link), source);
    try {
      await symlink(target, link, windows ? "junction" : "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || (await realpath(link)) !== installed) throw error;
    }
  }
  await publishBackend(result);
}

export async function publishPluginManifest(source: PluginSource, outDir: string) {
  await atomicWrite(join(outDir, "plugin.json"), source.manifest);
}
