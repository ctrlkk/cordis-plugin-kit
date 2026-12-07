import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { type ClientArtifact, clientArtifactFile, pluginFrontendSourceEntry } from "cordis-plugin-sdk/artifacts";
import { compilePluginCss } from "cordis-plugin-sdk/build/css";
import { sharedModuleNames } from "cordis-plugin-sdk/shared-modules";
import { type BuildOptions, type BuildResult, build } from "esbuild";
import { atomicWrite, buildErrorMessage, type PluginBuildOptions } from "./plugin-build.ts";

export function clientBuildOptions(options: PluginBuildOptions): BuildOptions {
  return {
    absWorkingDir: resolve(options.clientDirectory),
    entryPoints: [`./${pluginFrontendSourceEntry}`],
    outfile: join(resolve(options.outDir), "public", "frontend.js"),
    write: false,
    logLevel: "silent",
    bundle: true,
    format: "cjs",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: true,
    external: [...sharedModuleNames],
    define: { "process.env.NODE_ENV": '"production"' },
    assetNames: "assets/[name]-[hash]",
    publicPath: `/plugins/${options.id}/`,
    loader: {
      ".png": "file",
      ".jpg": "file",
      ".jpeg": "file",
      ".gif": "file",
      ".webp": "file",
      ".avif": "file",
      ".svg": "file",
      ".ico": "file",
      ".woff": "file",
      ".woff2": "file",
      ".ttf": "file",
      ".otf": "file",
      ".eot": "file",
    },
    // 将 CommonJS 的局部变量封在 factory 内，所有共享依赖交给宿主的 require。
    banner: {
      js: `globalThis.__PLAYGROUND_MODULES__.register(${JSON.stringify(options.id)}, function(require) {\nvar module = { exports: {} }; var exports = module.exports;`,
    },
    footer: { js: "return module.exports;\n});" },
    plugins: [
      {
        name: "plugin-styles",
        setup(build) {
          build.onResolve({ filter: /\.module\.css\?plugin$/ }, ({ path, resolveDir }) => ({
            path: resolve(resolveDir, path.slice(0, -"?plugin".length)),
            namespace: "plugin-css-module",
          }));
          build.onResolve({ filter: /^css$/, namespace: "plugin-css-module" }, ({ importer, pluginData }) => ({
            path: importer,
            namespace: "plugin-css-content",
            pluginData,
          }));
          build.onLoad({ filter: /.*/, namespace: "plugin-css-module" }, async ({ path }) => {
            const filename = `${options.id}/client/${relative(options.clientDirectory, path)}`;
            const { classes, css } = compilePluginCss(filename, await readFile(path));
            return {
              contents: `import "css"; export default ${JSON.stringify(classes)}; export const styles = "";`,
              loader: "js",
              pluginData: css,
              watchFiles: [path],
            };
          });
          build.onLoad({ filter: /.*/, namespace: "plugin-css-content" }, ({ path, pluginData }) => ({
            contents: pluginData as string,
            loader: "css",
            resolveDir: dirname(path),
          }));
          // Vite 开发时内联样式；独立产物仍将样式输出到 frontend.css。
          build.onResolve({ filter: /\.css\?inline$/ }, ({ path, resolveDir }) => ({
            path: resolve(resolveDir, path.slice(0, -"?inline".length)),
            namespace: "plugin-styles",
          }));
          build.onLoad({ filter: /.*/, namespace: "plugin-styles" }, ({ path }) => ({
            contents: `import ${JSON.stringify(`./${basename(path)}`)}; export default "";`,
            loader: "js",
            resolveDir: dirname(path),
          }));
        },
      },
    ],
  };
}

export async function publishClientFailure(options: PluginBuildOptions, error: string): Promise<ClientArtifact> {
  let revision = "";
  try {
    const previous: unknown = JSON.parse(await readFile(join(options.outDir, clientArtifactFile), "utf8"));
    if (previous && typeof previous === "object" && "revision" in previous && typeof previous.revision === "string") {
      revision = previous.revision;
    }
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
  }
  const artifact = { revision, error };
  await atomicWrite(join(options.outDir, clientArtifactFile), JSON.stringify(artifact));
  return artifact;
}

export async function publishClientResult(options: PluginBuildOptions, result: BuildResult): Promise<ClientArtifact> {
  if (result.errors.length) return publishClientFailure(options, await buildErrorMessage(result));
  const revision = randomUUID();
  const publicDir = join(resolve(options.outDir), "public");
  let hasCss = false;
  for (const output of result.outputFiles ?? []) {
    const name = relative(publicDir, output.path);
    // 资源使用内容哈希共享；只有入口按 generation 隔离，不改写构建结果里的 URL。
    const target = name.startsWith(`assets${sep}`) ? join(publicDir, name) : join(publicDir, revision, name);
    if (name === "frontend.css") hasCss = true;
    // 同名哈希资源也原子替换，避免旧页面在重建时读到被截断的资源。
    await atomicWrite(target, output.contents);
  }
  if (!hasCss) await atomicWrite(join(publicDir, revision, "frontend.css"), "");
  const artifact = { revision };
  // 新版本所有文件写完后才更新指针，旧 generation 与哈希资源留给旧页面。
  await atomicWrite(join(options.outDir, clientArtifactFile), JSON.stringify(artifact));
  return artifact;
}

export async function buildPluginClient(options: PluginBuildOptions): Promise<ClientArtifact> {
  let result: BuildResult;
  try {
    result = await build(clientBuildOptions(options));
  } catch (error) {
    return publishClientFailure(options, error instanceof Error ? error.message : String(error));
  }
  return publishClientResult(options, result);
}
