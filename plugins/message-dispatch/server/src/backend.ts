import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createMessageDispatcher,
  DEFAULT_DISPATCH_SETTINGS,
  MESSAGE_DISPATCH_SERVICE,
  type DispatchSettings,
} from "@fatfish/message-dispatch";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { z } from "zod";

const settingsSchema = z.object({
  maxQueue: z.int().min(1),
  debounceMs: z.int().min(1000).max(10000),
});

function readSettings(file: string): DispatchSettings {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    return settingsSchema.parse(saved);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return { ...DEFAULT_DISPATCH_SETTINGS };
  }
}

function writeSettings(file: string, settings: DispatchSettings) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export default {
  name: "message-dispatch",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const settingsFile = join(dataDir, "settings.json");
    const dispatcher = createMessageDispatcher(readSettings(settingsFile));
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
      writeSettings(settingsFile, result.data);
      dispatcher.configure(result.data);
      return c.json(dispatcher.snapshot());
    });

    ctx.effect(() => () => {
      disposed = true;
      dispatcher.stop();
    });
    ctx.provide(MESSAGE_DISPATCH_SERVICE, dispatcher);
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
