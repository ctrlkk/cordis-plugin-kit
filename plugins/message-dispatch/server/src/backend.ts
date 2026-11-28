import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { z } from "zod";
import type { DispatchStatus } from "../../shared/status.ts";
import { createScheduler } from "./scheduler.ts";

const settingsSchema = z.object({
  debounceMs: z.int().min(100).max(10_000),
  maxQueue: z.int().min(1).max(100),
});

export default {
  name: "message-dispatch",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const settings = createJsonConfig({
      file: join(dataDir, "settings.json"),
      schema: settingsSchema,
      defaults: { debounceMs: 1000, maxQueue: 10 },
    });
    const scheduler = createScheduler(settings.get(), ctx.logger());
    const lifetime = new AbortController();
    let removeTestRunner: (() => void) | undefined;

    const status = (): DispatchStatus => ({ ...scheduler.status(), testRunnerEnabled: !!removeTestRunner });
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(status()));
    app.put("/settings", async (c) => {
      const result = settingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "防抖时间须为 100～10000 毫秒，队列容量须为 1～100 条。" }, 400);
      if (lifetime.signal.aborted) return c.json({ error: "消息调度已停用。" }, 503);
      scheduler.configure(settings.update(() => result.data));
      return c.json(status());
    });
    app.post("/test-runner", (c) => {
      if (lifetime.signal.aborted) return c.json({ error: "消息调度已停用。" }, 503);
      if (removeTestRunner) return c.json(status());
      if (scheduler.service.runnerName !== null) return c.json({ error: "已接入其他 Runner。" }, 409);
      removeTestRunner = scheduler.service.registerRunner("测试 Runner", async ({ messages, reply }) => {
        await reply(`消息调度测试：本批收到 ${messages.length} 条消息。`);
      });
      return c.json(status());
    });
    app.delete("/test-runner", (c) => {
      removeTestRunner?.();
      removeTestRunner = undefined;
      return c.json(status());
    });

    ctx.effect(() => () => {
      lifetime.abort();
      scheduler.stop();
    });
    ctx.provide("messageDispatch", scheduler.service);
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
