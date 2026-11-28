import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_DISPATCH_SERVICE, type MessageDispatch } from "@fatfish/message-dispatch";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { z } from "zod";
import type { QQBotConfigInput, QQBotSnapshot } from "../../shared/types.ts";
import { createQQBotAdapter } from "./adapter.ts";
import { createQQBotBinding } from "./binding.ts";

const configSchema = z.object({
  enabled: z.boolean(),
  appId: z.string().trim().max(256),
  clientSecret: z.string().trim().max(512),
});

function readConfig(file: string): QQBotConfigInput {
  try {
    return configSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return { enabled: false, appId: "", clientSecret: "" };
  }
}

function writeConfig(file: string, config: QQBotConfigInput) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export default {
  name: "qqbot",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const configFile = join(dataDir, "config.json");
    let config = readConfig(configFile);
    let disposed = false;
    const adapter = createQQBotAdapter();
    function applyConfig(next: QQBotConfigInput) {
      if (next.enabled !== config.enabled || next.appId !== config.appId || next.clientSecret !== config.clientSecret) {
        writeConfig(configFile, next);
        config = next;
        adapter.configure(config);
      } else if (adapter.snapshot().status === "error") {
        adapter.configure(config);
      }
    }
    const binding = createQQBotBinding(({ appId, appSecret }) => {
      const next = configSchema.parse({ enabled: true, appId, clientSecret: appSecret });
      if (!next.appId || !next.clientSecret) throw new Error("QQ Bot 绑定凭证不完整。");
      applyConfig(next);
    });
    const snapshot = (): QQBotSnapshot => ({
      config: { enabled: config.enabled, appId: config.appId, hasClientSecret: config.clientSecret !== "" },
      binding: binding.snapshot(),
      ...adapter.snapshot(),
    });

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
      if (!next.clientSecret && next.appId === config.appId) next.clientSecret = config.clientSecret;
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
      adapter.configure(config);
      return () => {
        disposed = true;
        binding.cancel();
        adapter.stop();
      };
    });
  },
} satisfies BackendPlugin;
