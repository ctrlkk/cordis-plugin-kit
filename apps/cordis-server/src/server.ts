import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createApp } from "./create-app.ts";
import { defaultDataDir, serve } from "./http.ts";

const { values } = parseArgs({
  options: {
    artifacts: { type: "string" },
    "data-dir": { type: "string" },
    "web-dir": { type: "string" },
    "watch-artifacts": { type: "boolean", default: false },
  },
});
const artifacts = values.artifacts ? resolve(values.artifacts) : fileURLToPath(new URL("./", import.meta.url));
const webDir = values["web-dir"] ? resolve(values["web-dir"]) : values.artifacts ? join(artifacts, "web") : undefined;
const application = await createApp({
  pluginsDir: join(artifacts, "plugins"),
  webDir,
  dataDir: values["data-dir"] ? resolve(values["data-dir"]) : defaultDataDir,
  watchArtifacts: values["watch-artifacts"],
  publicOrigin: process.env.CORDIS_PUBLIC_ORIGIN,
});
const port = webDir ? (process.env.PORT ?? 5178) : (process.env.CORDIS_SERVER_PORT ?? process.env.PORT ?? 5179);
serve(application, Number(port));
