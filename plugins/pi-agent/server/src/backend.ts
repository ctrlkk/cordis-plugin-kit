import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BackendPlugin } from "cordis-plugin-sdk/host";
import { Hono } from "hono";
import { createJsonConfig } from "json-config";
import type { AgentCapabilities, AgentTools, MessageDispatch, Workspace } from "message-contract";
import { z } from "zod";
import type { ModelCheck, PiAgentStatus } from "../../shared/status.ts";
import { createPiAgent, readRoleFile } from "./agent.ts";
import { createBuiltInCapabilities } from "./capabilities/index.ts";
import { defaults, settingsSchema } from "./config.ts";
import { createConfiguredModelRuntime } from "./pi-runtime.ts";
import { getWorkspaceExtensionPaths } from "./workspace-extensions.ts";

const roleSchema = z.object({ role: z.string().max(100_000) });

export default {
  name: "pi-agent",
  inject: ["webui"],
  apply(ctx, { id, dataDir }) {
    const logger = ctx.logger();
    const settings = createJsonConfig({
      file: join(dataDir, "settings.json"),
      schema: settingsSchema,
      defaults,
    });
    const files = {
      role: join(dataDir, "prompts", "role.txt"),
      models: join(dataDir, "pi", "models.json"),
      auth: join(dataDir, "pi", "auth.json"),
    };
    const piDir = join(dataDir, "pi");
    let modelCheck: ModelCheck = { status: "unchecked" };
    let lastRun: PiAgentStatus["lastRun"];
    let unregister: (() => void) | undefined;
    let getDispatch: (() => MessageDispatch | undefined) | undefined;
    let workspace: Workspace | undefined;
    let agentCapabilities: AgentCapabilities | undefined;
    let agentTools: AgentTools | undefined;
    let checkToken = 0;

    /** 校验模型配置与凭据；OAuth 凭据临近过期时会在此刷新，但不发起模型请求。 */
    async function checkModel() {
      const token = ++checkToken;
      modelCheck = { status: "checking" };
      try {
        const { model, authSource } = await createConfiguredModelRuntime(settings.get().model, files);
        if (token === checkToken) {
          modelCheck = {
            status: "ok",
            model: {
              provider: model.provider,
              id: model.id,
              contextWindow: model.contextWindow,
              input: [...model.input],
              auth: authSource,
            },
          };
        }
      } catch (error) {
        if (token === checkToken) {
          modelCheck = { status: "error", error: error instanceof Error ? error.message : String(error) };
        }
      }
      logger.info("Pi 模型配置检查完成", {
        event: "model.check",
        status: modelCheck.status,
        ...(modelCheck.error ? { error: modelCheck.error } : {}),
      });
    }

    /** 按启用状态注册或注销 Agent；调度器重新提供服务时会先注销再重新绑定。 */
    function applyRegistration() {
      unregister?.();
      unregister = undefined;
      const dispatch = getDispatch?.();
      const current = workspace;
      const capabilities = agentCapabilities;
      if (!dispatch || !current || !capabilities) return;
      if (!settings.get().enabled) {
        logger.info("Pi Agent 未启用，不接入消息调度", { event: "agent.disabled" });
        return;
      }
      const release: (() => void)[] = [];
      try {
        for (const capability of createBuiltInCapabilities({ workspace: current, logger })) {
          release.push(capabilities.register(capability));
        }
        const agent = createPiAgent({
          getSettings: settings.get,
          role: () => readRoleFile(files.role),
          workspace: current,
          agentCapabilities: capabilities,
          agentTools,
          piDir,
          logger,
          onRun: ({ outcome, durationMs }) => {
            lastRun = { at: new Date().toISOString(), outcome, durationMs };
          },
        });
        const unregisterAgent = dispatch.registerAgent(agent);
        unregister = () => {
          try {
            unregisterAgent();
          } finally {
            for (const dispose of release) dispose();
          }
        };
      } catch (error) {
        for (const dispose of release) dispose();
        throw error;
      }
      logger.info("Pi Agent 已接入消息调度", { event: "agent.registered", agent: dispatch.agentName });
    }

    // 不强依赖调度器：未接入时只提供配置与模型检查，等调度器启用后再注册。
    ctx.inject(["messageDispatch", "workspace", "agentCapabilities", "agentTools"], (scope) => {
      const dispatch = scope.messageDispatch;
      getDispatch = () => dispatch;
      workspace = scope.workspace;
      agentCapabilities = scope.agentCapabilities;
      agentTools = scope.agentTools;
      applyRegistration();
      scope.effect(() => () => {
        unregister?.();
        unregister = undefined;
        getDispatch = undefined;
        workspace = undefined;
        agentCapabilities = undefined;
        agentTools = undefined;
      });
    });

    async function extensions(): Promise<string[]> {
      const root = workspace?.root;
      if (!root) return [];
      const paths = await getWorkspaceExtensionPaths(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      return paths.map((path) => path.replaceAll("\\", "/").slice(root.length + 1));
    }

    async function snapshot(): Promise<PiAgentStatus> {
      const current = settings.get();
      return {
        settings: current,
        role: await readRoleFile(files.role),
        registered: unregister !== undefined,
        agent: getDispatch?.()?.agentName ?? null,
        model: modelCheck,
        files: {
          models: { path: files.models, exists: existsSync(files.models) },
          auth: { path: files.auth, exists: existsSync(files.auth) },
        },
        workspace: { root: workspace?.root ?? "", extensions: await extensions() },
        tools: [
          "read",
          "write",
          "edit",
          "grep",
          "find",
          "ls",
          process.platform === "win32" ? "powershell" : "bash",
          "view_image",
          "send_file",
          ...(agentTools?.list() ?? []).map(({ name }) => name),
        ],
        lastRun,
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
      if (!parsed.success) return c.json({ error: "请提交有效的 Agent 设置。" }, 400);
      const before = settings.get();
      const next = settings.update(() => parsed.data);
      logger.info("Pi Agent 设置已更新", {
        event: "settings.updated",
        enabled: next.enabled,
        model: `${next.model.provider}/${next.model.id}`,
      });
      // 模型与拆分设置在每轮运行时读取，只有启用状态变化才需要重新注册。
      if (before.enabled !== next.enabled) applyRegistration();
      const modelChanged = before.model.provider !== next.model.provider || before.model.id !== next.model.id;
      if (next.enabled && (!before.enabled || modelChanged)) {
        void checkModel();
      } else if (modelChanged) {
        // 已保存的模型变更后，旧检查结果不能继续代表当前模型。
        checkToken++;
        modelCheck = { status: "unchecked" };
      }
      return c.json(await snapshot());
    });
    app.put("/role", async (c) => {
      const parsed = roleSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "角色提示词不能超过 100000 字符。" }, 400);
      await mkdir(dirname(files.role), { recursive: true });
      await writeFile(files.role, parsed.data.role, { encoding: "utf8", mode: 0o600 });
      logger.info("角色提示词已更新", { event: "role.updated", length: parsed.data.role.length });
      return c.json(await snapshot());
    });
    app.post("/model/check", async (c) => {
      await checkModel();
      return c.json(await snapshot());
    });

    ctx.effect(() => ctx.webui.register(id, app));
    void checkModel();
  },
} satisfies BackendPlugin;
