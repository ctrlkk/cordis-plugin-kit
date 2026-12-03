import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Hono } from "hono";
import type { Agent, AgentInput, AgentRunInput, ReplySyntax, Workspace } from "message-contract";
import { createAgentCapabilities, createAgentTools } from "message-kit";
import { expect, onTestFinished, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAgentSession: vi.fn(),
  inMemory: vi.fn(),
  resourceLoader: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(), readFile: vi.fn().mockResolvedValue("角色") }));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: mocks.createAgentSession,
  defineTool: <T extends object>(definition: T) => definition,
  detectSupportedImageMimeTypeFromFile: vi.fn(),
  resizeImage: vi.fn(),
  SettingsManager: { inMemory: mocks.inMemory },
  DefaultResourceLoader: class {
    constructor(options: unknown) {
      mocks.resourceLoader(options);
    }
    async reload() {}
    getExtensions() {
      return { errors: [], extensions: [] };
    }
  },
}));
vi.mock("../src/pi-runtime.ts", () => ({
  createConfiguredModelRuntime: vi.fn().mockResolvedValue({
    modelRuntime: {},
    model: { provider: "custom", id: "test-model", contextWindow: 10000, maxTokens: 100 },
  }),
}));
vi.mock("../src/pi-session.ts", () => ({
  createSessionStore: () => ({ open: vi.fn().mockResolvedValue({ getSessionName: () => "session" }) }),
}));
vi.mock("../src/workspace-extensions.ts", () => ({ getWorkspaceExtensionPaths: vi.fn().mockResolvedValue([]) }));

import { createPiAgent } from "../src/agent.ts";
import backend from "../src/backend.ts";
import { createBuiltInCapabilities } from "../src/capabilities/index.ts";
import { createConfiguredModelRuntime } from "../src/pi-runtime.ts";
import { getWorkspaceExtensionPaths } from "../src/workspace-extensions.ts";

const settings = {
  enabled: true,
  model: { provider: "custom", id: "test-model", thinking_level: "low" as const },
  splitter: {
    enable: true,
    max_length: 512,
    max_sentence_num: 10,
    max_split_num: 3,
    remove_bracketed_narration: true,
  },
};

const shellTool = process.platform === "win32" ? "powershell" : "bash";

function createWorkspace(): Workspace {
  return {
    root: "/workspace",
    cacheDir: "/workspace/cache",
    downloadToCache: vi.fn(),
  };
}

function registerBuiltInCapabilities(workspace: Workspace, logger: Logger) {
  const capabilities = createAgentCapabilities();
  const unregister = new Map(
    createBuiltInCapabilities({ workspace, logger }).map((capability) => [
      capability.name,
      capabilities.register(capability),
    ]),
  );
  return { capabilities, unregister };
}

/** 模拟一次 Pi 会话：prompt 执行时先走一次工具循环，再发出助手消息；prompt 钩子最先执行。 */
function createSession(options: { reply?: string; prompt?: () => Promise<void> } = {}) {
  const prompt = vi.fn(async () => {
    await options.prompt?.();
    const decision = await session.agent.finishTurn?.({ message: { stopReason: "toolUse" }, toolResults: [{}] });
    if (decision?.action === "end") return;
    await emitAgentEvent({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: options.reply ?? "第一句。第二句。" }],
      },
    });
  });
  let emitAgentEvent!: (event: object) => Promise<void>;
  const session = {
    model: { inputLimits: { images: { resize: { maxWidth: 1024 } } } },
    agent: {
      finishTurn: undefined as
        | ((turn: {
            message: { stopReason: string };
            toolResults: unknown[];
          }) => Promise<{ action: string } | undefined>)
        | undefined,
      subscribe: (handler: typeof emitAgentEvent) => {
        emitAgentEvent = handler;
        return vi.fn();
      },
      state: {} as { errorMessage?: string },
    },
    subscribe: () => vi.fn(),
    bindExtensions: vi.fn(),
    prompt,
    abort: vi.fn(),
    extensionRunner: { emit: vi.fn() },
    dispose: vi.fn(),
  };
  return session;
}

function createRunInput(overrides: Partial<AgentRunInput> = {}): AgentRunInput {
  return {
    sessionId: "test",
    input: { messages: [] },
    onReply: vi.fn(async () => {}),
    nextPrompt: vi.fn(async () => undefined),
    ...overrides,
  };
}

test("在工具循环边界用同一会话的下一次 prompt 接收新消息，回复按片段交给渠道", async () => {
  const input: AgentInput = { messages: [] };
  const steering: AgentInput = {
    messages: [{ sender: { id: "1", nickname: "用户" }, time: new Date(), content: [{ type: "text", text: "追加" }] }],
  };
  const session = createSession({
    reply: "第一句。第二句。\n\n看图：\n![图](missing.png) [开心] 说明。\n\n![视频](missing.mp4)",
  });
  mocks.createAgentSession.mockResolvedValue({ session } as never);
  const onRun = vi.fn();
  const workspace = createWorkspace();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
  const { capabilities } = registerBuiltInCapabilities(workspace, logger);
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace,
    agentCapabilities: capabilities,
    piDir: "/data/pi",
    logger,
    onRun,
  });
  const input2: AgentInput = {
    messages: [{ sender: { id: "1", nickname: "甲" }, time: new Date(), content: [{ type: "text", text: "看看" }] }],
  };
  const nextPrompt = vi.fn().mockResolvedValueOnce(steering).mockResolvedValue(undefined);
  const sendFile = vi.fn();
  const onReply = vi.fn(async () => {});

  await agent.run(createRunInput({ input: input2, nextPrompt, onReply, sendFile }));

  expect(createConfiguredModelRuntime).toHaveBeenCalledWith(settings.model, {
    models: "/data/pi/models.json",
    auth: "/data/pi/auth.json",
  });
  expect(mocks.createAgentSession).toHaveBeenCalledWith(
    expect.objectContaining({
      model: expect.objectContaining({ contextWindow: 10000 }),
      thinkingLevel: "low",
      tools: expect.arrayContaining(["read", "edit", "grep", "find", "ls", shellTool, "view_image", "send_file"]),
      customTools: expect.arrayContaining([
        expect.objectContaining({ name: "view_image" }),
        expect.objectContaining({ name: "send_file" }),
      ]),
    }),
  );
  expect(mocks.resourceLoader).toHaveBeenCalledWith(
    expect.objectContaining({
      cwd: "/workspace",
      systemPrompt: expect.stringContaining("<role>\n角色\n</role>\n<capabilities>"),
      noExtensions: true,
      additionalExtensionPaths: [],
      extensionFactories: [expect.any(Function)],
    }),
  );
  expect(mocks.inMemory).toHaveBeenCalledWith({
    compaction: { enabled: true },
    cacheWarming: "off",
    enableAnalytics: false,
  });
  expect(getWorkspaceExtensionPaths).toHaveBeenCalledWith("/workspace");
  expect(session.prompt).toHaveBeenCalledTimes(2);
  expect(session.prompt).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('<user_input user_id="1" date='),
    expect.objectContaining({ expandPromptTemplates: false, source: "rpc" }),
  );
  expect(session.prompt).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining("追加"),
    expect.objectContaining({ expandPromptTemplates: false, source: "rpc" }),
  );
  expect(onReply).toHaveBeenCalledExactlyOnceWith({
    groups: [
      ["第一句"],
      ["第二句"],
      [
        "看图：\n",
        { type: "image", href: "missing.png", alt: "图", raw: "![图](missing.png)" },
        " ",
        { type: "capability", name: "sticker", raw: "[开心]", data: { name: "开心" } },
        " 说明。",
      ],
      [{ type: "video", href: "missing.mp4", raw: "![视频](missing.mp4)" }],
    ],
  });
  expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "completed" }));
  expect(session.dispose).toHaveBeenCalledOnce();
});

test("没有渠道发文件能力时不提供 send_file 工具", async () => {
  const session = createSession();
  mocks.createAgentSession.mockResolvedValue({ session } as never);
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    piDir: "/data/pi",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
  });

  await agent.run(createRunInput());

  const tools = mocks.createAgentSession.mock.calls.at(-1)?.[0] as { tools: string[] };
  expect(tools.tools).toContain("view_image");
  expect(tools.tools).not.toContain("send_file");
});

test("每次运行读取最新的能力，注册表拒绝重名", async () => {
  const workspace = createWorkspace();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { capabilities, unregister } = registerBuiltInCapabilities(workspace, logger as never);
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace,
    agentCapabilities: capabilities,
    piDir: "/data/pi",
    logger: logger as never,
  });

  async function loadContext() {
    mocks.createAgentSession.mockResolvedValue({ session: createSession() });
    await agent.run(createRunInput());
    const { extensionFactories } = mocks.resourceLoader.mock.lastCall![0] as { extensionFactories: ExtensionFactory[] };
    const on = vi.fn();
    await extensionFactories[0]!({ on } as never);
    return on;
  }

  expect(await loadContext()).toHaveBeenCalledTimes(3);

  expect(() => capabilities.register({ name: "memory" })).toThrow("已注册");
  unregister.get("memory")!();
  expect(await loadContext()).toHaveBeenCalledTimes(2);

  const unregisterReplacement = capabilities.register({ name: "memory" });
  expect(await loadContext()).toHaveBeenCalledTimes(3);
  unregisterReplacement();
  expect(logger.warn).not.toHaveBeenCalled();
});

test("外部语法随注册生效，同位置优先匹配字典序靠前的能力，注销后保留原文", async () => {
  const capabilities = createAgentCapabilities();
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    agentCapabilities: capabilities,
    piDir: "/data/pi",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
  });
  const raw = "[external]";
  const syntax: ReplySyntax<string> = { pattern: /^\[external\]/, toData: (match) => match[0] };
  const unregisterFirst = capabilities.register({ name: "a-external", syntax });
  const unregisterLast = capabilities.register({ name: "z-external", syntax });

  async function runReply() {
    mocks.createAgentSession.mockResolvedValue({ session: createSession({ reply: raw }) });
    const onReply = vi.fn<AgentRunInput["onReply"]>(async () => {});
    await agent.run(createRunInput({ onReply }));
    expect(onReply).toHaveBeenCalledOnce();
    return onReply.mock.lastCall?.[0];
  }

  expect(await runReply()).toEqual({ groups: [[{ type: "capability", name: "a-external", raw, data: raw }]] });
  unregisterFirst();
  expect(await runReply()).toEqual({ groups: [[{ type: "capability", name: "z-external", raw, data: raw }]] });
  unregisterLast();
  expect(await runReply()).toEqual({ groups: [[raw]] });
});

test("未提供能力注册表时仍可运行，不把贴纸语法解析为片段", async () => {
  mocks.createAgentSession.mockResolvedValue({ session: createSession({ reply: "[开心]" }) });
  const agent = createPiAgent({
    getSettings: () => ({ ...settings, splitter: { ...settings.splitter, remove_bracketed_narration: false } }),
    role: async () => "角色",
    workspace: createWorkspace(),
    piDir: "/data/pi",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
  });
  const onReply = vi.fn();

  await agent.run(createRunInput({ onReply }));

  expect(onReply).toHaveBeenCalledExactlyOnceWith({ groups: [["[开心]"]] });
});

test("启用、禁用与卸载 Pi Agent 时同步注册和释放内置能力", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "pi-agent-registration-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }));
  const agentCapabilities = createAgentCapabilities();
  agentCapabilities.register({ name: "external" });
  const agentTools = createAgentTools();
  const workspace = createWorkspace();
  let registered: Agent | undefined;
  const messageDispatch = {
    registerAgent(agent: Agent) {
      expect(registered).toBeUndefined();
      expect(agentCapabilities.list().map(({ name }) => name)).toEqual(["external", "date", "memory", "sticker"]);
      registered = agent;
      return () => {
        registered = undefined;
      };
    },
    get agentName() {
      return registered?.name ?? null;
    },
  };
  let api!: Hono;
  let detach!: () => void;
  const scope = {
    agentCapabilities,
    agentTools,
    workspace,
    messageDispatch,
    effect: (setup: () => () => void) => {
      detach = setup();
    },
  };
  backend.apply(
    {
      logger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
      inject: (_services: string[], apply: (current: typeof scope) => void) => apply(scope),
      effect: (setup: () => unknown) => setup(),
      webui: {
        register(_id: string, app: Hono) {
          api = app;
        },
      },
    } as never,
    { id: "pi-agent", dataDir },
  );

  const updateEnabled = (enabled: boolean) =>
    api.request("/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...settings, enabled }),
    });

  expect((await updateEnabled(true)).status).toBe(200);
  expect(registered?.name).toBe("Pi Agent");
  // 工具在每轮运行时从注册表读取：插件启停在下一轮生效，不需要重新注册 Agent。
  const unregisterTool = agentTools.register({ name: "web_search", execute: () => {} });
  expect(registered?.name).toBe("Pi Agent");
  expect(await (await api.request("/")).json()).toMatchObject({ tools: expect.arrayContaining(["web_search"]) });
  unregisterTool();
  expect(await (await api.request("/")).json()).toMatchObject({ tools: expect.not.arrayContaining(["web_search"]) });
  expect((await updateEnabled(false)).status).toBe(200);
  expect(registered).toBeUndefined();
  expect(agentCapabilities.list()).toEqual([{ name: "external" }]);
  expect((await updateEnabled(true)).status).toBe(200);
  expect(registered?.name).toBe("Pi Agent");

  detach();
  expect(registered).toBeUndefined();
  expect(agentCapabilities.list()).toEqual([{ name: "external" }]);
});

test("其他插件注册的工具在每轮创建会话时交给 Pi，停用后下一轮即消失", async () => {
  const agentTools = createAgentTools();
  const webSearch = { name: "web_search", execute: vi.fn() };
  const unregister = agentTools.register(webSearch);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    agentTools,
    piDir: "/data/pi",
    logger,
  });

  mocks.createAgentSession.mockResolvedValue({ session: createSession() } as never);
  await agent.run(createRunInput());
  expect(mocks.createAgentSession).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tools: expect.arrayContaining(["web_search"]),
      customTools: expect.arrayContaining([expect.objectContaining({ name: "view_image" }), webSearch]),
    }),
  );

  unregister();
  await agent.run(createRunInput());
  expect(mocks.createAgentSession).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tools: expect.not.arrayContaining(["web_search"]),
      customTools: expect.not.arrayContaining([webSearch]),
    }),
  );
});

test("调度器中止时停止本轮，不把中止当作失败", async () => {
  const controller = new AbortController();
  const session = createSession({
    prompt: async () => {
      controller.abort();
    },
  });
  mocks.createAgentSession.mockResolvedValue({ session } as never);
  const onRun = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    piDir: "/data/pi",
    logger: logger as never,
    onRun,
  });
  const nextPrompt = vi.fn();

  const onReply = vi.fn(async () => {});
  await expect(agent.run(createRunInput({ nextPrompt, signal: controller.signal, onReply }))).resolves.toBeUndefined();

  expect(session.abort).toHaveBeenCalledOnce();
  expect(onReply).not.toHaveBeenCalled();
  expect(nextPrompt).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
  expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "aborted" }));
});

test("模型出错时抛出错误并记录失败", async () => {
  const session = createSession();
  session.prompt = vi.fn(async () => {
    session.agent.state.errorMessage = "provider unreachable";
  });
  mocks.createAgentSession.mockResolvedValue({ session } as never);
  const onRun = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    piDir: "/data/pi",
    logger: logger as never,
    onRun,
  });

  await expect(agent.run(createRunInput())).rejects.toThrow("provider unreachable");

  expect(logger.error).toHaveBeenCalledWith(
    "Pi 本轮处理失败",
    expect.objectContaining({ event: "agent.run.failed", reason: "provider unreachable" }),
  );
  expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed" }));
  expect(session.dispose).toHaveBeenCalledOnce();
});
