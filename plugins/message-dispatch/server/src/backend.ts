import { join } from "node:path";
import { createMessageDispatcher, type DispatchSettings } from "message-dispatch";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { z } from "zod";

const defaultSettings = {
  maxQueue: 10,
  debounceMs: 1000,
} satisfies DispatchSettings;

const settingsSchema = z.object({
  maxQueue: z.int().min(1),
  debounceMs: z.int().min(1000).max(10000),
});

export default {
  name: "message-dispatch",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const settings = createJsonConfig({
      file: join(dataDir, "settings.json"),
      schema: settingsSchema,
      defaults: defaultSettings,
    });
    const dispatcher = createMessageDispatcher(settings.get());
    let disposed = false;

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(dispatcher.snapshot()));
    app.put("/settings", async (c) => {
      const result = settingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "队列容量须为正整数，防抖时长须为 1000–10000 毫秒。" }, 400);
      if (disposed) return c.json({ error: "主消息调度插件正在停用。" }, 503);
      dispatcher.configure(settings.update(() => result.data));
      return c.json(dispatcher.snapshot());
    });

    ctx.effect(() => () => {
      disposed = true;
      dispatcher.stop();
    });
    ctx.provide("messageDispatch", dispatcher);
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
