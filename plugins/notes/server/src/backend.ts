import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { z } from "zod";
import { createNotesStore } from "./store.ts";

const inputSchema = z.object({ text: z.string().trim().min(1).max(2000) });

export default {
  name: "notes",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const store = createNotesStore(join(dataDir, "notes.json"));
    const app = new Hono();
    app.get("/", (c) => c.json(store.list()));
    app.post("/", async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "请提交有效的 JSON。" }, 400);
      }
      const result = inputSchema.safeParse(body);
      if (!result.success) {
        return c.json({ error: "请输入 1～2000 个字符的便签内容。" }, 400);
      }
      return c.json(store.create(result.data.text), 201);
    });
    app.delete("/:noteId", (c) => {
      if (!store.remove(c.req.param("noteId"))) {
        return c.json({ error: "这条便签不存在。" }, 404);
      }
      return c.body(null, 204);
    });
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
