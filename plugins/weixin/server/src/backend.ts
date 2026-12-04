import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { createReplyMedia } from "message-kit";
import { z } from "zod";
import type { WeixinRuntime, WeixinSnapshot } from "../../shared/status.ts";
import { createWeixinChannel, type DispatchAttachment } from "./channel.ts";
import { configSchema, defaults, inputSchema, mergeConfig, type WeixinConfig } from "./config.ts";
import { createFileSyncBufferStore } from "./sync-buffer-store.ts";

/** 影响连接的配置项；只改管理员时不重启渠道。 */
function connectionKey(config: WeixinConfig) {
  return JSON.stringify([config.enabled, config.account_id, config.token]);
}

export default {
  name: "weixin",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults,
    });
    let runtime: WeixinRuntime = { status: "idle" };
    let attachment: DispatchAttachment | undefined;
    let stopped = false;

    const channel = createWeixinChannel({
      getConfig: config.get,
      saveCredentials: ({ accountId, token }) => {
        config.update((current) => ({ ...current, account_id: accountId, token }));
      },
      onStatus: (next) => {
        runtime = next;
      },
      getDispatch: () => attachment,
      createSyncBufferStore: (accountId) => createFileSyncBufferStore(dataDir, accountId),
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

    const snapshot = (): WeixinSnapshot => {
      const { enabled, account_id, token, admins } = config.get();
      return {
        enabled,
        account_id,
        has_token: !!token,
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

    const verifyCodeSchema = z.object({ code: z.string().trim().min(1).max(64) });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(snapshot()));
    app.put("/config", async (c) => {
      const result = inputSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) {
        return c.json({ error: "请提交有效的启用状态、账号 ID 与管理员列表。" }, 400);
      }
      if (stopped) return c.json({ error: "Weixin 插件已停用。" }, 503);
      const before = connectionKey(config.get());
      const next = config.update((current) => mergeConfig(current, result.data));
      logger.info("Weixin 配置已更新", { event: "config.updated", enabled: next.enabled });
      applyConnection(connectionKey(next) !== before);
      return c.json(snapshot());
    });
    app.post("/login", (c) => {
      if (stopped) return c.json({ error: "Weixin 插件已停用。" }, 503);
      const current = config.get();
      if (!current.enabled) return c.json({ error: "请先启用 Weixin，再进行扫码授权。" }, 400);
      if (current.account_id && current.token) return c.json({ error: "已配置凭证，无需扫码授权。" }, 400);
      // 没有凭证时 start 会进入扫码流程，这里用它重新生成二维码。
      void channel.start();
      return c.json(snapshot());
    });
    app.post("/verify-code", async (c) => {
      if (stopped) return c.json({ error: "Weixin 插件已停用。" }, 503);
      const result = verifyCodeSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) return c.json({ error: "请输入微信客户端显示的数字验证码。" }, 400);
      if (!channel.submitVerifyCode(result.data.code)) {
        return c.json({ error: "当前没有等待验证码的登录流程。" }, 409);
      }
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
