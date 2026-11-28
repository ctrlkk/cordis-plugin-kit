import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shellArtifactFile } from "cordis-plugin-sdk/artifacts";
import { defineConfig } from "vite";
import { sourcePlugins } from "./vite-plugins.ts";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const pluginsDir = fileURLToPath(new URL("../../plugins/", import.meta.url));
const backend = process.env.CORDIS_SERVER_URL ?? `http://127.0.0.1:${process.env.CORDIS_SERVER_PORT ?? 5179}`;
// 保留浏览器访问的 Host，使后端能对照同源 Origin。
const backendProxy = { target: backend, changeOrigin: false };
const proxy = {
  "/api": backendProxy,
  "^/plugins/[^/]+/.+": backendProxy,
};

export default defineConfig({
  root: resolve(projectRoot, "src"),
  envDir: projectRoot,
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { dedupe: ["react", "react-dom", "@deepseek-ai/cordis"] },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT ?? 5178),
    strictPort: true,
    proxy,
    watch: { ignored: ["**/.local/**", "**/dist/**"] },
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        "**/.local/**",
        "**/plugins/*/server/**",
      ],
    },
  },
  preview: { host: "127.0.0.1", proxy },
  plugins: [
    sourcePlugins(pluginsDir),
    {
      name: "artifact-shell",
      apply: "build",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: shellArtifactFile,
          source: JSON.stringify({ revision: randomUUID() }),
        });
      },
    },
  ],
  build: {
    outDir: resolve(projectRoot, "dist"),
    // watch 期间旧页面仍可能请求旧 hash，保留旧资源直到下次显式 clean。
    emptyOutDir: false,
  },
});
