import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { MessageDispatch } from "message-contract";
import { z } from "zod";
import type { QQBotStatus } from "../../shared/status.ts";
import { createGateway } from "./gateway.ts";
import { createBinding } from "./qr-binding.ts";

const credentialsSchema = z.object({
  appId: z.string().trim().max(256),
  clientSecret: z.string().trim().max(512),
});

const configSchema = credentialsSchema.extend({ enabled: z.boolean() })
  .refine(({ enabled, appId, clientSecret }) => !enabled || !!(appId && clientSecret));
const connectionSchema = z.object({ enabled: z.boolean() });

export default {
  name: "qqbot",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: { enabled: false, appId: "", clientSecret: "" },
    });
    const lifetime = new AbortController();
    let dispatch: MessageDispatch | undefined;
    const logger = ctx.logger();
    const gateway = createGateway(() => dispatch, logger);
    const binding = createBinding(({ appId, appSecret }) => {
      const next = config.update(() => ({ enabled: true, appId, clientSecret: appSecret }));
      gateway.connect({ appId: next.appId, appSecret: next.clientSecret });
    }, logger);

    function status(): QQBotStatus {
      const { enabled, appId, clientSecret } = config.get();
      return {
        enabled, appId, hasSecret: !!clientSecret,
        ...gateway.status(),
        binding: binding.status(),
        dispatch: dispatch ? { runnerName: dispatch.runnerName } : null,
      };
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(status()));
    app.post("/binding", (c) => {
      if (lifetime.signal.aborted) return c.json({ error: "QQ Bot 插件已停用。" }, 503);
      binding.start();
      return c.json(status());
    });
    app.delete("/binding", (c) => {
      binding.cancel();
      return c.json(status());
    });
    app.put("/credentials", async (c) => {
      const result = credentialsSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "请提交有效的 App ID 和 Client Secret。" }, 400);
      if (lifetime.signal.aborted) return c.json({ error: "QQ Bot 插件已停用。" }, 503);
      const { appId } = result.data;
      const current = config.get();
      const clientSecret = result.data.clientSecret || (appId === current.appId ? current.clientSecret : "");
      if (!appId || !clientSecret) return c.json({ error: "请填写 App ID 和 Client Secret。" }, 400);
      config.update(() => ({ enabled: true, appId, clientSecret }));
      binding.cancel();
      gateway.connect({ appId, appSecret: clientSecret });
      return c.json(status());
    });
    app.put("/connection", async (c) => {
      const result = connectionSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "请提交有效的连接状态。" }, 400);
      if (lifetime.signal.aborted) return c.json({ error: "QQ Bot 插件已停用。" }, 503);
      const { enabled } = result.data;
      const { appId, clientSecret } = config.get();
      if (enabled && (!appId || !clientSecret)) return c.json({ error: "请先配置 QQ Bot 凭证。" }, 400);
      config.update((current) => ({ ...current, enabled }));
      binding.cancel();
      if (enabled) gateway.connect({ appId, appSecret: clientSecret });
      else gateway.stop();
      return c.json(status());
    });

    ctx.effect(() => {
      const { enabled, appId, clientSecret } = config.get();
      if (enabled) gateway.connect({ appId, appSecret: clientSecret });
      return () => {
        lifetime.abort();
        binding.cancel();
        gateway.stop();
      };
    });
    ctx.inject(["messageDispatch"], (scope) => {
      const service: MessageDispatch = scope.get("messageDispatch");
      scope.effect(() => {
        dispatch = service;
        return () => {
          if (dispatch === service) dispatch = undefined;
        };
      });
    });
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
