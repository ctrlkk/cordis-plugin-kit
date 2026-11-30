import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { expect, test, vi } from "vitest";
import type { AgentInput, AgentRunInput, Workspace } from "message-contract";
import { createAgentContext } from "message-kit";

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
    stickersDir: "/workspace/stickers",
    downloadToCache: vi.fn(),
    resolveStickerPath: vi.fn(async () => undefined),
  };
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
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    piDir: "/data/pi",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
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
        { type: "sticker", name: "开心", raw: "[开心]" },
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

test("每次运行读取最新的上下文提供者，重名提供者同样并入", async () => {
  const agentContext = createAgentContext();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const agent = createPiAgent({
    getSettings: () => settings,
    role: async () => "角色",
    workspace: createWorkspace(),
    agentContext,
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

  const unregister = agentContext.register({ name: "external" });
  const unregisterMemory = agentContext.register({ name: "memory" });
  expect(await loadContext()).toHaveBeenCalledTimes(5);
  expect(logger.warn).not.toHaveBeenCalled();

  unregisterMemory();
  unregister();
  expect(await loadContext()).toHaveBeenCalledTimes(3);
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
