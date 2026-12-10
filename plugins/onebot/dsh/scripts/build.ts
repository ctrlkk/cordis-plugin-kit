import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const absWorkingDir = fileURLToPath(new URL("..", import.meta.url));

await Promise.all([
  build({
    absWorkingDir,
    entryPoints: ["src/index.ts"],
    outfile: "dist/index.js",
    bundle: true,
    external: ["@deepseek-ai/*", "fflate", "tar", "zod"],
    format: "esm",
    platform: "node",
    target: "node24.9",
  }),
  build({
    absWorkingDir,
    entryPoints: ["src/client.tsx"],
    outfile: "dist/client.js",
    bundle: true,
    external: ["react", "react/jsx-runtime"],
    format: "cjs",
    platform: "browser",
    banner: {
      js: 'window.__ModuleLoader__.load({ id: "dsh-cordis-onebot", factory: (require) => { const module = { exports: {} };',
    },
    footer: { js: "return module.exports; } });" },
  }),
]);

await Promise.all([
  copyFile(new URL("../../../../LICENSE", import.meta.url), new URL("../dist/LICENSE", import.meta.url)),
  copyFile(new URL(import.meta.resolve("lucide-react/LICENSE")), new URL("../dist/LICENSE.lucide", import.meta.url)),
]);
