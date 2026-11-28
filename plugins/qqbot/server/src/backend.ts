import { join } from "node:path";
import { MESSAGE_DISPATCH_SERVICE, type MessageDispatch } from "@fatfish/message-dispatch";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { z } from "zod";
import type { QQBotConfigInput, QQBotSnapshot } from "../../shared/types.ts";
import { createQQBotAdapter } from "./adapter.ts";
import { createQQBotBinding } from "./binding.ts";

const configSchema = z.object({
  enabled: z.boolean(),
  appId: z.string().trim().max(256),
  clientSecret: z.string().trim().max(512),
});

export default {
  name: "qqbot",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults: { enabled: false, appId: "", clientSecret: "" },
    });
    let disposed = false;
    const adapter = createQQBotAdapter();
    function applyConfig(next: QQBotConfigInput) {
      const current = config.get();
      if (next.enabled !== current.enabled || next.appId !== current.appId || next.clientSecret !== current.clientSecret) {
        adapter.configure(config.update(() => next));
      } else if (adapter.snapshot().status === "error") {
        adapter.configure(current);
      }
    }
    const binding = createQQBotBinding(({ appId, appSecret }) => {
      const next = configSchema.parse({ enabled: true, appId, clientSecret: appSecret });
      if (!next.appId || !next.clientSecret) throw new Error("QQ Bot 绑定凭证不完整。");
      applyConfig(next);
    });
    const snapshot = (): QQBotSnapshot => {
      const { enabled, appId, clientSecret } = config.get();
      return {
        config: { enabled, appId, hasClientSecret: clientSecret !== "" },
        binding: binding.snapshot(),
        ...adapter.snapshot(),
      };
    };

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(snapshot()));
    app.post("/binding", (c) => {
      if (disposed) return c.json({ error: "QQ Bot 插件正在停用。" }, 503);
      binding.start();
      return c.json(snapshot());
    });
    app.delete("/binding", (c) => {
      if (disposed) return c.json({ error: "QQ Bot 插件正在停用。" }, 503);
      binding.cancel();
      return c.json(snapshot());
    });
    app.put("/config", async (c) => {
      const result = configSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "请提交有效的 QQ Bot 配置。" }, 400);
      if (disposed) return c.json({ error: "QQ Bot 插件正在停用。" }, 503);

      const next = result.data;
      const current = config.get();
      if (!next.clientSecret && next.appId === current.appId) next.clientSecret = current.clientSecret;
      if (next.enabled && (!next.appId || !next.clientSecret)) {
        return c.json({ error: "启用连接前，请填写 App ID 和 Client Secret。" }, 400);
      }
      applyConfig(next);
      binding.cancel();
      return c.json(snapshot());
    });
    ctx.effect(() => ctx.webui.register(id, app));
    ctx.inject([MESSAGE_DISPATCH_SERVICE], (dispatchContext) => {
      const dispatch: MessageDispatch = dispatchContext.get(MESSAGE_DISPATCH_SERVICE);
      dispatchContext.effect(() => adapter.attachDispatcher(dispatch));
    });
    ctx.effect(() => {
      adapter.configure(config.get());
      return () => {
        disposed = true;
        binding.cancel();
        adapter.stop();
      };
    });
  },
} satisfies BackendPlugin;
