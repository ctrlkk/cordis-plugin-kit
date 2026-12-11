import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { z } from "zod";
import type { BilibiliSnapshot } from "../../shared/config.ts";
import { createAuthorization } from "./authorization.ts";
import { BilibiliClient } from "./bilibili.ts";
import { coverTool, downloadTool, videoTools } from "./tools.ts";

const configSchema = z.object({
  // 不接受完整 Cookie 头；保留 SESSDATA 原有的百分号编码。
  sessdata: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[!-~]*$/)
    .refine((value) => !/[;,"\\]/.test(value)),
});

export default {
  name: "bilibili-tools",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: { sessdata: "" },
    });
    const client = new BilibiliClient(() => config.get().sessdata);
    const authorization = createAuthorization((sessdata) => {
      config.update(() => ({ sessdata }));
    });
    const snapshot = (): BilibiliSnapshot => ({
      has_sessdata: Boolean(config.get().sessdata),
      authorization: authorization.snapshot(),
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(snapshot()));
    app.post("/authorization", (c) => {
      authorization.start();
      return c.json(snapshot());
    });
    app.delete("/authorization", (c) => {
      authorization.cancel();
      return c.json(snapshot());
    });
    app.put("/config", async (c) => {
      const result = configSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "请只填写 SESSDATA 的值，或清空会话。" }, 400);
      config.update(() => result.data);
      authorization.cancel();
      return c.json(snapshot());
    });
    ctx.effect(() => authorization.cancel);
    ctx.effect(() => ctx.webui.register(id, app));

    ctx.inject(["agentTools"], (scope) => {
      for (const tool of videoTools(logger, client)) {
        scope.effect(() => scope.agentTools.register(tool));
      }
    });
    ctx.inject(["agentTools", "workspace"], (scope) => {
      for (const tool of [coverTool(logger, client, scope.workspace), downloadTool(logger, client, scope.workspace)]) {
        scope.effect(() => scope.agentTools.register(tool));
      }
    });
  },
} satisfies BackendPlugin;
