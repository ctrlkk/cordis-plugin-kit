import { join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { Agent, MessageDispatch, Workspace } from "message-contract";
import { createAgentCapabilities, createAgentTools, createWorkspace } from "message-kit";
import { z } from "zod";
import type { DispatchSettings, DispatchStatus } from "../../shared/status.ts";
import { createQueueLoop } from "./queue-loop.ts";

const settingsSchema = z.object({
  debounce_ms: z.number().int().min(1000).max(10_000),
  max_queue: z.number().int().min(1).max(1000),
  preprocess_group_media: z.boolean(),
});

const defaults: DispatchSettings = { debounce_ms: 1000, max_queue: 10, preprocess_group_media: true };

/** 工作区与各插件的数据目录平级（.local/workspace），渠道和 Agent 插件都经由服务访问。 */
function workspaceRoot(dataDir: string) {
  return join(dataDir, "..", "..", "workspace");
}

export default {
  name: "message-dispatch",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const settings = createJsonConfig({
      file: join(dataDir, "settings.json"),
      schema: settingsSchema,
      defaults,
    });
    const workspace: Workspace = createWorkspace(workspaceRoot(dataDir));
    const capabilities = createAgentCapabilities();
    const agentTools = createAgentTools();
    let agent: Agent | undefined;
    let stopped = false;

    const loop = createQueueLoop({
      settings: settings.get(),
      getAgent: () => agent,
      workspace,
      capabilities,
      logger,
    });

    const dispatch: MessageDispatch = {
      getBot: (sessionId) => loop.getBot(sessionId),
      registerAgent(next) {
        if (agent) throw new Error(`已有 Agent（${agent.name ?? "未命名"}）接入消息调度。`);
        agent = next;
        // 未接入期间积压的触发消息现在可以处理了。
        loop.retrigger();
        logger.info("Agent 已接入消息调度", { event: "agent.registered", agent: next.name ?? null });
        return () => {
          if (agent !== next) return;
          agent = undefined;
          logger.info("Agent 已退出消息调度", { event: "agent.removed", agent: next.name ?? null });
        };
      },
      get agentName() {
        return agent ? (agent.name ?? "未命名 Agent") : null;
      },
    };

    const status = (): DispatchStatus => ({
      settings: settings.get(),
      agent: dispatch.agentName,
      ...loop.stats(),
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    });
    app.get("/", (c) => c.json(status()));
    app.put("/settings", async (c) => {
      const result = settingsSchema.safeParse(await c.req.json().catch(() => null));
      if (!result.success) {
        return c.json({ error: "防抖时间须为 1000～10000 毫秒，队列容量须为 1～1000 条。" }, 400);
      }
      if (stopped) return c.json({ error: "消息调度已停用。" }, 503);
      loop.configure(settings.update(() => result.data));
      logger.info("消息调度设置已更新", {
        event: "settings.updated",
        debounce_ms: result.data.debounce_ms,
        max_queue: result.data.max_queue,
      });
      return c.json(status());
    });

    ctx.provide("workspace", workspace);
    ctx.provide("agentCapabilities", capabilities);
    ctx.provide("agentTools", agentTools);
    ctx.provide("messageDispatch", dispatch);
    ctx.effect(() => () => {
      stopped = true;
      loop.stop();
    });
    ctx.effect(() => ctx.webui.register(id, app));
  },
} satisfies BackendPlugin;
