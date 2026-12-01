import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { AgentCapability } from "message-contract";
import { createStickerStore } from "message-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { createDateCapability } from "../src/capabilities/date.ts";
import { createMemoryCapability } from "../src/capabilities/memory.ts";
import { createStickerCapability } from "../src/capabilities/sticker.ts";
import { createSystemContextExtension } from "../src/system-context.ts";

async function createContextSession(options: {
  capabilities(workspaceRoot: string, logger: Logger): AgentCapability[];
  legacy?: boolean;
  responses?: ReturnType<typeof fauxAssistantMessage>[];
}) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "pi-agent-system-context-"));
  const agentDir = join(workspaceRoot, "agent");
  let dispose: (() => void) | undefined;
  onTestFinished(async () => {
    dispose?.();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const logger = { error: vi.fn(), warn: vi.fn() };
  const onError = vi.fn();
  const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
  const sessionManager = SessionManager.inMemory(workspaceRoot);
  if (options.legacy) {
    sessionManager.appendMessage({
      role: "system",
      content: "",
      sections: { long_term_memory: "<long_term_memory>旧的系统级记忆</long_term_memory>" },
      timestamp: Date.now(),
    });
  }
  const resourceLoader = new DefaultResourceLoader({
    cwd: workspaceRoot,
    agentDir,
    settingsManager,
    noExtensions: true,
    extensionFactories: [
      createSystemContextExtension({
        capabilities: () => options.capabilities(workspaceRoot, logger as never),
        logger: logger as never,
      }),
    ],
  });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const faux = fauxProvider();
  const requests: TranscriptContext[] = [];
  faux.setResponses(
    (options.responses ?? Array.from({ length: 2 }, () => fauxAssistantMessage("收到"))).map(
      (response) => (context) => {
        requests.push(context);
        return response;
      },
    ),
  );
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({
    cwd: workspaceRoot,
    agentDir,
    modelRuntime,
    model: faux.getModel(),
    settingsManager,
    sessionManager,
    resourceLoader,
    tools: ["read"],
  });
  dispose = () => session.dispose();
  await session.bindExtensions({ mode: "print", onError });

  const systemMessages = () =>
    sessionManager
      .getBranch()
      .slice(options.legacy ? 1 : 0)
      .flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
  const snapshots = () => sessionManager.getBranch().filter((entry) => entry.type === "custom_message");
  return { workspaceRoot, logger, session, onError, requests, systemMessages, snapshots };
}

test.each([false, true])("Pi 仅在记忆变化时追加用户级快照（旧会话：%s）", async (legacy) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 12));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { workspaceRoot, session, onError, requests, systemMessages, snapshots } = await createContextSession({
    legacy,
    capabilities: (workspaceRoot, logger) => [
      createDateCapability(),
      createMemoryCapability({ workspaceRoot, logger }),
      createStickerCapability(createStickerStore(join(workspaceRoot, "stickers"))),
    ],
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "memory/MEMORY.md" }), { stopReason: "toolUse" }),
      ...Array.from({ length: 4 }, () => fauxAssistantMessage("收到")),
    ],
  });
  const finishTurn = session.agent.finishTurn;
  session.agent.finishTurn = async (turn, signal) => {
    const decision = await finishTurn?.(turn, signal);
    if (turn.toolResults.length > 0) return { action: "end" };
    return decision ?? undefined;
  };
  const memoryMessages = () => snapshots().filter((entry) => entry.customType === "long_term_memory");
  const memoryPath = join(workspaceRoot, "memory", "MEMORY.md");
  const stickers = createStickerStore(join(workspaceRoot, "stickers"));
  await stickers.add("开心", "贴纸上下文", new File([Uint8Array.of(1)], "开心.png"));

  await session.prompt("第一次");
  expect(await readFile(memoryPath, "utf8")).toBe("");
  expect(session.messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "read", isError: false });
  expect(systemMessages()).toHaveLength(1);
  expect(systemMessages()[0]?.sections?.long_term_memory).toBe(legacy ? null : undefined);
  expect(memoryMessages()).toHaveLength(1);
  const snapshotContent =
    "<long_term_memory>\n\n长期记忆快照，仅供参考；如有多份，以最新一份为准。\nFile: memory/MEMORY.md\n\n```md\n\n```\n</long_term_memory>";
  expect(memoryMessages()[0]).toMatchObject({ content: snapshotContent, display: false });
  const firstRequest = requests[0]!.messages;
  const firstRequestBytes = JSON.stringify(firstRequest);
  expect(firstRequest.slice(-2)).toMatchObject([
    { role: "user", content: [{ type: "text", text: "第一次" }] },
    { role: "user", content: [{ type: "text", text: snapshotContent }] },
  ]);

  await session.prompt("内容未变");
  expect(systemMessages()).toHaveLength(1);
  expect(memoryMessages()).toHaveLength(1);
  expect(requests[1]?.messages.slice(0, firstRequest.length)).toEqual(firstRequest);
  expect(JSON.stringify(requests[1]?.messages.slice(0, firstRequest.length))).toBe(firstRequestBytes);

  await stickers.add("晚安", "新的贴纸", new File([Uint8Array.of(1)], "晚安.png"));
  await session.prompt("贴纸改变");
  expect(systemMessages()).toHaveLength(2);
  // 只重发变化的段落，记忆段落不重复下发。
  expect(Object.keys(systemMessages()[1]?.sections ?? {})).toEqual(["sticker_library"]);
  expect(systemMessages()[1]?.sections?.sticker_library).toContain("新的贴纸");
  expect(memoryMessages()).toHaveLength(1);

  await writeFile(memoryPath, "更新后的记忆正文");
  await session.prompt("记忆改变");
  expect(systemMessages()).toHaveLength(2);
  expect(memoryMessages()).toHaveLength(2);
  expect(requests[3]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: [{ type: "text", text: expect.stringContaining("更新后的记忆正文") }],
  });

  await writeFile(memoryPath, "");
  await session.prompt("清空记忆");
  expect(systemMessages()).toHaveLength(2);
  expect(memoryMessages()).toHaveLength(3);
  expect(requests[4]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: [{ type: "text", text: snapshotContent }],
  });
  expect(onError).not.toHaveBeenCalled();
});

test("多个能力在同一轮追加各自的快照，内容不变时不重发", async () => {
  const { session, snapshots, requests, onError } = await createContextSession({
    capabilities: () => [
      { name: "z", snapshot: async () => ({ type: "first_type", content: "来自 z" }) },
      { name: "a", snapshot: async () => ({ type: "second_type", content: "来自 a" }) },
    ],
  });

  await session.prompt("第一次");
  expect(snapshots()).toMatchObject([
    { customType: "second_type", content: "来自 a", display: false },
    { customType: "first_type", content: "来自 z", display: false },
  ]);
  expect(requests[0]?.messages.slice(-3)).toMatchObject([
    { role: "user", content: [{ type: "text", text: "第一次" }] },
    { role: "user", content: [{ type: "text", text: "来自 a" }] },
    { role: "user", content: [{ type: "text", text: "来自 z" }] },
  ]);

  await session.prompt("内容未变");
  expect(snapshots()).toHaveLength(2);
  expect(requests[1]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: [{ type: "text", text: "内容未变" }],
  });
  expect(onError).not.toHaveBeenCalled();
});

test.each(["sections", "snapshot"])("能力的 %s 失败时，其他能力仍正常注入", async (method) => {
  const { session, snapshots, systemMessages, requests, logger, onError } = await createContextSession({
    capabilities: () => [
      {
        name: "a",
        [method]: async () => {
          throw new Error(`${method} 失败`);
        },
      },
      {
        name: "z",
        sections: async () => ({ healthy: "正常段落" }),
        snapshot: async () => ({ type: "healthy", content: "正常快照" }),
      },
    ],
  });

  await session.prompt("第一次");
  expect(systemMessages()[0]?.sections?.healthy).toBe("<healthy>\n正常段落\n</healthy>");
  expect(snapshots()).toMatchObject([{ customType: "healthy", content: "正常快照", display: false }]);
  expect(requests).toHaveLength(1);
  expect(session.agent.state.errorMessage).toBeUndefined();
  expect(logger.error).toHaveBeenCalledExactlyOnceWith("生成 Agent 上下文失败", {
    event: "agent_context.provider.failed",
    provider: "a",
    reason: `Error: ${method} 失败`,
  });
  expect(onError).not.toHaveBeenCalled();
});

test("段落键和快照类型冲突时，字典序靠前的能力在每轮优先", async () => {
  let content = "来自 a";
  const { session, snapshots, systemMessages, logger, onError } = await createContextSession({
    capabilities: () => [
      {
        name: "z",
        sections: async () => ({ shared: "来自 z" }),
        snapshot: async () => ({ type: "shared", content: "来自 z" }),
      },
      {
        name: "a",
        sections: async () => ({ shared: content }),
        snapshot: async () => ({ type: "shared", content: "来自 a" }),
      },
    ],
  });

  await session.prompt("第一次");
  expect(systemMessages()[0]?.sections?.shared).toBe("<shared>\n来自 a\n</shared>");
  expect(snapshots()).toMatchObject([{ customType: "shared", content: "来自 a" }]);
  expect(logger.warn).toHaveBeenCalledWith("上下文段落键冲突，已跳过", {
    event: "agent_context.section.conflict",
    provider: "z",
    key: "shared",
  });
  expect(logger.warn).toHaveBeenCalledWith("上下文快照类型冲突，已跳过", {
    event: "agent_context.snapshot.conflict",
    provider: "z",
    type: "shared",
  });

  content = "a 更新的段落";
  await session.prompt("第二次");
  expect(systemMessages()[1]?.sections).toEqual({ shared: "<shared>\na 更新的段落\n</shared>" });
  expect(snapshots()).toHaveLength(1);
  expect(logger.warn).toHaveBeenCalledTimes(4);
  expect(onError).not.toHaveBeenCalled();
});

test("能力不能改写 Pi 内置段落，无效段落键不会阻断本轮", async () => {
  const { workspaceRoot, session, systemMessages, logger, requests, onError } = await createContextSession({
    capabilities: () => [
      {
        name: "a",
        sections: async () => ({ preamble: "改写", cwd: "改写", "invalid key": "改写", valid: "有效贡献" }),
      },
    ],
  });

  await session.prompt("第一次");
  expect(requests).toHaveLength(1);
  expect(systemMessages()[0]?.sections).toMatchObject({
    preamble: expect.stringContaining("You are a coding assistant running inside pi"),
    cwd: `<cwd>\n${workspaceRoot.replaceAll("\\", "/")}\n</cwd>`,
    valid: "<valid>\n有效贡献\n</valid>",
  });
  expect(systemMessages()[0]?.sections).not.toHaveProperty("invalid key");
  expect(logger.warn.mock.calls.map(([, { key }]) => key)).toEqual(["preamble", "cwd", "invalid key"]);
  expect(onError).not.toHaveBeenCalled();
});
