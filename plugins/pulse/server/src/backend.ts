import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";

export default {
  name: "pulse",
  inject: ["webui"],
  apply(ctx, { id }) {
    let ticks = 0;
    const startedAt = new Date().toISOString();
    ctx.effect(() => {
      const timer = setInterval(() => {
        ticks += 1;
      }, 1000);
      return () => clearInterval(timer);
    });

    const snapshot = () => ({
      ticks,
      startedAt,
      now: new Date().toISOString(),
      pid: process.pid,
      memory: process.memoryUsage(),
    });
    const app = new Hono();
    app.get("/", (c) => c.json(snapshot()));
    app.post("/reset", (c) => {
      ticks = 0;
      return c.json(snapshot());
    });
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
