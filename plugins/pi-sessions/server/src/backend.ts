import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { PiSessionSettings, SessionsSnapshot } from "../../shared/types.ts";
import { defaults, settingsSchema } from "./config.ts";
import { isSafeSessionFile, listSessions, readSessionDetail } from "./session-reader.ts";

export default {
  name: "pi-sessions",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const settings = createJsonConfig<PiSessionSettings>({
      file: join(dataDir, "settings.json"),
      schema: settingsSchema,
      defaults,
    });
    // 默认查看 pi-agent 插件记录的会话目录；也可以在设置里指向任意 pi 会话目录。
    const defaultDir = join(dataDir, "..", "pi-agent", "pi", "sessions");

    function resolvedDir(): string {
      const raw = settings.get().sessionsDir.trim();
      return raw ? resolve(raw) : defaultDir;
    }

    async function snapshot(): Promise<SessionsSnapshot> {
      const dir = resolvedDir();
      const dirExists = existsSync(dir);
      return {
        settings: settings.get(),
        resolvedDir: dir,
        dirExists,
        sessions: dirExists
          ? await listSessions(dir).catch((error: NodeJS.ErrnoException) => {
              logger.warn("读取会话目录失败", { event: "sessions.list.error", dir, error: error.message });
              return [];
            })
          : [],
      };
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", async (c) => c.json(await snapshot()));
    app.put("/settings", async (c) => {
      const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "请提交有效的会话目录设置。" }, 400);
      settings.update(() => parsed.data);
      logger.info("会话目录设置已更新", { event: "settings.updated", sessionsDir: parsed.data.sessionsDir });
      return c.json(await snapshot());
    });
    app.get("/session/:file", async (c) => {
      const file = c.req.param("file");
      if (!isSafeSessionFile(file)) return c.json({ error: "无效的会话文件名。" }, 400);
      try {
        return c.json(await readSessionDetail(resolvedDir(), file));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return c.json({ error: "会话文件不存在，可能已被移动或删除。" }, 404);
        logger.warn("读取会话详情失败", { event: "session.detail.error", file, error: String(error) });
        return c.json({ error: error instanceof Error ? error.message : "读取会话文件失败。" }, 500);
      }
    });

    ctx.effect(() => ctx.webui.register(id, app));
    void snapshot();
  },
} satisfies BackendPlugin;
