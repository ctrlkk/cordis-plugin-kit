import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import { createReplyMedia } from "message-kit";
import { DEFAULT_SNOWLUMA_VERSION, normalizeSnowLumaRepo } from "snowluma";
import type { DispatchAttachment } from "./attachment.ts";
import { createOneBotChannel } from "./channel.ts";
import { configSchema, connectionKey, defaults, inputSchema, mergeConfig, type SnowLumaSettings } from "./config.ts";
import type { OneBotRuntime, OneBotSnapshot } from "../../shared/status.ts";

export default {
  name: "onebot",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const config = createJsonConfig({
      file: join(dataDir, "config.json"),
      schema: configSchema,
      defaults,
    });
    let runtime: OneBotRuntime = { status: "idle" };
    let attachment: DispatchAttachment | undefined;
    let stopped = false;

    const channel = createOneBotChannel({
      getConfig: config.get,
      onStatus: (next) => {
        runtime = next;
      },
      getDispatch: () => attachment,
      snowlumaDir: join(dataDir, "snowluma", "app"),
      runtimeDir: join(dataDir, "snowluma", "runtime"),
      logger,
    });

    // 渠道不强依赖调度器：未接入时消息被丢弃并记录日志，SnowLuma 管理与指令仍然可用。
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

    const snapshot = (): OneBotSnapshot => {
      const current: SnowLumaSettings = config.get();
      return {
        enabled: current.enabled,
        mode: current.mode,
        snowluma_repo: normalizeSnowLumaRepo(current.snowluma_repo),
        snowluma_version: DEFAULT_SNOWLUMA_VERSION,
        accept_agreement: current.accept_agreement,
        ws_url: current.ws_url,
        has_token: !!current.token,
        qq_mode: current.qq_mode ?? null,
        qq_id: current.qq_id ?? null,
        wake_keywords: current.wake_keywords,
        groups: current.groups,
        private_chats: current.private_chats,
        group_members: current.group_members,
        admins: current.admins,
        receive_image: current.receive_image,
        receive_video: current.receive_video,
        receive_audio: current.receive_audio,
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
        return c.json({ error: "请提交有效的启用状态、连接模式与作用域配置。" }, 400);
      }
      if (stopped) return c.json({ error: "OneBot 插件已停用。" }, 503);
      const before = connectionKey(config.get());
      const next = config.update((current) => mergeConfig(current, result.data));
      logger.info("OneBot 配置已更新", { event: "config.updated", enabled: next.enabled, mode: next.mode });
      applyConnection(connectionKey(next) !== before);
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
