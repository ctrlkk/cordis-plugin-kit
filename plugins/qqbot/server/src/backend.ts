import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { createReplyMedia } from "message-kit";
import type { QQBotRuntime, QQBotSnapshot } from "../../shared/status.ts";
import { createQQBotChannel, type DispatchAttachment } from "./channel.ts";
import { configSchema, defaults, inputSchema, mergeConfig, type QQBotConfig } from "./config.ts";

/** 影响连接的配置项；只改管理员时不重连。 */
function connectionKey(config: QQBotConfig) {
  return JSON.stringify([config.enabled, config.app_id, config.app_secret]);
}

export default {
  name: "qqbot",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults,
    });
    let runtime: QQBotRuntime = { status: "idle" };
    let attachment: DispatchAttachment | undefined;
    let stopped = false;

    const channel = createQQBotChannel({
      getConfig: config.get,
      saveCredentials: ({ appId, appSecret }) => {
        config.update((current) => ({ ...current, app_id: appId, app_secret: appSecret }));
      },
      onStatus: (next) => {
        runtime = next;
      },
      getDispatch: () => attachment,
      logger,
    });

    // 渠道不强依赖调度器：未接入时消息被丢弃并记录日志，扫码绑定与管理指令仍然可用。
    // 调度器重新提供服务时，这里会先卸载再重新绑定。
    ctx.inject(["messageDispatch", "workspace"], (scope) => {
      const { messageDispatch: dispatch, workspace } = scope;
      attachment = {
        getBot: (sessionId) => dispatch.getBot(sessionId),
        replyMedia: createReplyMedia(workspace),
        get agentName() {
          return dispatch.agentName;
        },
      };
      scope.effect(() => () => {
        attachment = undefined;
      });
    });

    const snapshot = (): QQBotSnapshot => {
      const { enabled, app_id, app_secret, admins } = config.get();
      return {
        enabled,
        app_id,
        has_secret: !!app_secret,
        admins,
        runtime,
        dispatch: { connected: !!attachment, agent: attachment?.agentName ?? null },
      };
    };

    /** 停用即断开；启用且连接相关配置变化（或尚未连接）时重新启动渠道。 */
    function applyConnection(changed: boolean) {
      const current = config.get();
      if (!current.enabled) {
        channel.stop();
        runtime = { status: "idle" };
        return;
      }
      if (changed || runtime.status === "idle") void channel.start();
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(snapshot()));
    app.put("/config", async (c) => {
      const result = inputSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) {
        return c.json({ error: "请提交有效的启用状态、AppID 与管理员列表。" }, 400);
      }
      if (stopped) return c.json({ error: "QQ Bot 插件已停用。" }, 503);
      const before = connectionKey(config.get());
      const next = config.update((current) => mergeConfig(current, result.data));
      logger.info("QQ Bot 配置已更新", { event: "config.updated", enabled: next.enabled });
      applyConnection(connectionKey(next) !== before);
      return c.json(snapshot());
    });
    app.post("/login", (c) => {
      if (stopped) return c.json({ error: "QQ Bot 插件已停用。" }, 503);
      const current = config.get();
      if (!current.enabled) return c.json({ error: "请先启用 QQ Bot，再进行扫码授权。" }, 400);
      if (current.app_id && current.app_secret) return c.json({ error: "已配置凭证，无需扫码授权。" }, 400);
      // 没有凭证时 start 会进入扫码流程，这里用它重新生成二维码。
      void channel.start();
      return c.json(snapshot());
    });

    ctx.effect(() => () => {
      stopped = true;
      channel.stop();
    });
    ctx.effect(() => ctx.webui.register(id, app));
    if (config.get().enabled) void channel.start();
  },
} satisfies BackendPlugin;
