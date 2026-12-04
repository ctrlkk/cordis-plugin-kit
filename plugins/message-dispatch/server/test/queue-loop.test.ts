import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@deepseek-ai/cordis";
import type { Agent, AgentCapabilities, ChannelReplyContext, PendingMessage, Workspace } from "message-contract";
import { createAgentCapabilities, createWorkspace } from "message-kit";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DispatchSettings } from "../../shared/status.ts";

vi.mock("../src/reply-delivery.ts", () => ({
  deliverReply: vi.fn(async () => undefined),
}));

import { createQueueLoop, type QueueLoop } from "../src/queue-loop.ts";
import { deliverReply } from "../src/reply-delivery.ts";

const debounceMs = 1000;

function createContext(conversationType: ChannelReplyContext["conversationType"]): ChannelReplyContext {
  return {
    platform: "onebot",
    conversationType,
    selfId: "bot",
    reply: vi.fn(async () => undefined),
    setTyping: vi.fn(async () => vi.fn()),
  };
}

function createTextMessage(text: string, isAt = false): PendingMessage {
  return {
    userId: "u1",
    nickname: "用户",
    date: new Date(),
    isAt,
    unifiedMessages: [{ type: "text", text }],
  };
}

function createImageMessage(url: string, isAt = false): PendingMessage {
  return {
    ...createTextMessage("", isAt),
    unifiedMessages: [{ type: "image", data: { url } }],
  };
}

interface Harness {
  directory: string;
  loop: QueueLoop;
  workspace: Workspace;
  capabilities: AgentCapabilities;
  download: ReturnType<typeof vi.fn>;
  setAgent(agent: Agent | undefined): void;
}

const harnesses: Harness[] = [];

function createHarness(agent: Agent | undefined, overrides: Partial<DispatchSettings> = {}): Harness {
  const directory = mkdtempSync(join(tmpdir(), "queue-loop-"));
  const agentCwd = join(directory, "workspace").replaceAll("\\", "/");
  const download = vi.fn(async (url: string) => ({
    realPath: `${agentCwd}/cache/${encodeURIComponent(url)}.png`,
    fileName: `${encodeURIComponent(url)}.png`,
  }));
  const workspace = createWorkspace(agentCwd, { download });
  const capabilities = createAgentCapabilities();
  let current = agent;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const loop = createQueueLoop({
    settings: { debounce_ms: debounceMs, max_queue: 10, preprocess_group_media: true, ...overrides },
    getAgent: () => current,
    workspace,
    capabilities,
    logger,
  });
  const harness: Harness = {
    loop,
    workspace,
    capabilities,
    download,
    setAgent(next) {
      current = next;
    },
    directory,
  };
  harnesses.push(harness);
  return harness;
}

async function advanceTriggerLoop() {
  await vi.advanceTimersByTimeAsync(debounceMs + 200);
  await Promise.resolve();
  await Promise.resolve();
}

function setupTimers() {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const { loop, directory } of harnesses.splice(0)) {
      loop.stop();
      rmSync(directory, { recursive: true, force: true });
    }
    vi.clearAllTimers();
    vi.useRealTimers();
  });
}

const agentRun = vi.fn<Agent["run"]>(async () => undefined);
const agent: Agent = { name: "测试", run: agentRun };

describe("回复交付", () => {
  setupTimers();

  test("将同一个能力注册表传给回复交付", async () => {
    const output = { groups: [["你好"]] };
    const { loop, capabilities } = createHarness({ run: async ({ onReply }) => onReply(output) });
    const ctx = createContext("private");
    loop.getBot("private:reply").enqueue(createTextMessage("在吗", true), ctx);

    await advanceTriggerLoop();

    expect(deliverReply).toHaveBeenCalledExactlyOnceWith(output, ctx, expect.objectContaining({ capabilities }));
    expect(vi.mocked(deliverReply).mock.lastCall?.[2].capabilities).toBe(capabilities);
  });
});

describe("群聊媒体预处理", () => {
  setupTimers();

  test("开启时在群聊消息入队后立即处理媒体", () => {
    const { loop, download, workspace } = createHarness(agent);
    loop.getBot("group:eager").enqueue(createImageMessage("https://example.test/eager.png"), createContext("group"));

    expect(download).toHaveBeenCalledExactlyOnceWith("https://example.test/eager.png", {
      cacheDir: `${workspace.root}/cache`,
      limit: 5 * 1024 * 1024,
    });
  });

  test("关闭时不处理普通群聊媒体", async () => {
    const { loop, download } = createHarness(agent, { preprocess_group_media: false });
    loop.getBot("group:lazy").enqueue(createImageMessage("https://example.test/lazy.png"), createContext("group"));
    await advanceTriggerLoop();

    expect(download).not.toHaveBeenCalled();
    expect(agentRun).not.toHaveBeenCalled();
  });

  test("关闭时在硬触发后处理完整积压批次中的媒体", async () => {
    const { loop, download, workspace } = createHarness(agent, { preprocess_group_media: false });
    const ctx = createContext("group");
    const url = "https://example.test/deferred.png";
    const bot = loop.getBot("group:deferred");

    bot.enqueue(createImageMessage(url), ctx);
    for (let index = 1; index < 5; index++) {
      bot.enqueue(createTextMessage(`普通消息 ${index}`), ctx);
    }
    await advanceTriggerLoop();
    expect(download).not.toHaveBeenCalled();

    bot.enqueue(createTextMessage("@机器人", true), ctx);
    await advanceTriggerLoop();

    expect(download).toHaveBeenCalledWith(url, expect.objectContaining({ limit: 5 * 1024 * 1024 }));
    expect(agentRun).toHaveBeenCalledTimes(1);
    expect(agentRun.mock.calls[0]?.[0].input.messages[0]?.content).toEqual([
      { type: "image", path: `cache/${encodeURIComponent(url)}.png` },
    ]);
    expect(agentRun.mock.calls[0]?.[0].sessionId).toBe("group:deferred");
    expect(workspace.root.endsWith("/workspace")).toBe(true);
  });

  test("关闭群聊预处理时私聊仍立即处理媒体", () => {
    const { loop, download } = createHarness(agent, { preprocess_group_media: false });
    loop
      .getBot("private:eager")
      .enqueue(createImageMessage("https://example.test/private.png", true), createContext("private"));

    expect(download).toHaveBeenCalledExactlyOnceWith(
      "https://example.test/private.png",
      expect.objectContaining({ limit: 5 * 1024 * 1024 }),
    );
  });

  test.each([
    { kind: "image", label: "图片", limit: 5 * 1024 * 1024 },
    { kind: "video", label: "视频", limit: 20 * 1024 * 1024 },
    { kind: "audio", label: "音频", limit: 5 * 1024 * 1024 },
  ] as const)("$label 只下载并提供路径占位，不调用转述或描述缓存", async ({ kind, limit }) => {
    const { loop, download, workspace } = createHarness(agent);
    const url = `https://example.test/${kind}`;
    const message = createTextMessage("看看这个", true);
    message.unifiedMessages.push({ type: kind, data: { url } });
    loop.getBot(`private:${kind}`).enqueue(message, createContext("private"));
    await advanceTriggerLoop();

    expect(download).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ limit }));
    // 图片路径相对 Agent 工作目录；其余媒体保留绝对路径。
    const path =
      kind === "image"
        ? `cache/${encodeURIComponent(url)}.png`
        : `${workspace.root}/cache/${encodeURIComponent(url)}.png`;
    expect(agentRun.mock.calls[0]?.[0].input.messages[0]?.content).toEqual([
      { type: "text", text: "看看这个" },
      { type: kind, path },
    ]);
  });

  test("递归下载引用中的媒体，并对重复资源去重", async () => {
    const { loop, download } = createHarness(agent);
    const url = "https://example.test/replied.png";
    const message = createImageMessage(url, true);
    message.unifiedMessages.unshift({
      type: "reply",
      data: { segments: [{ type: "reply", data: { segments: [{ type: "image", data: { url } }] } }] },
    });
    loop.getBot("private:reply-media").enqueue(message, createContext("private"));
    await advanceTriggerLoop();

    expect(download).toHaveBeenCalledTimes(1);
    const media = { type: "image", path: `cache/${encodeURIComponent(url)}.png` };
    expect(agentRun.mock.calls[0]?.[0].input.messages[0]?.content).toEqual([
      { type: "reply", content: [{ type: "reply", content: [media] }] },
      media,
    ]);
  });

  test("并发消息共享下载，但各自保留媒体路径", async () => {
    const { loop, download, workspace } = createHarness(agent);
    let finishDownload!: (result: { realPath: string; fileName: string }) => void;
    download.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDownload = resolve;
        }),
    );
    const url = "https://example.test/shared.png";
    const first = createImageMessage(url, true);
    const second = createImageMessage(url, true);
    const ctx = createContext("private");

    loop.getBot("private:shared-media").enqueue(first, ctx);
    loop.getBot("private:shared-media").enqueue(second, ctx);

    expect(download).toHaveBeenCalledTimes(1);
    finishDownload({ realPath: `${workspace.root}/cache/shared.png`, fileName: "shared.png" });
    await advanceTriggerLoop();

    const shared = { kind: "image", path: `${workspace.root}/cache/shared.png` };
    expect((await first.resourcesPromise)?.get(url)).toEqual(shared);
    expect((await second.resourcesPromise)?.get(url)).toEqual(shared);
    expect(agentRun.mock.calls[0]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "image", path: "cache/shared.png" }],
      [{ type: "image", path: "cache/shared.png" }],
    ]);
  });

  test.each([
    { kind: "image", label: "图片" },
    { kind: "video", label: "视频" },
    { kind: "audio", label: "音频" },
  ] as const)("$label 下载失败时保留类型占位，不阻断 Agent", async ({ kind }) => {
    const { loop, download } = createHarness(agent);
    download.mockRejectedValueOnce(new Error("下载失败"));
    const message = createTextMessage("", true);
    message.unifiedMessages = [{ type: kind, data: { url: `https://example.test/failed-${kind}` } }];
    loop.getBot(`private:failed-${kind}`).enqueue(message, createContext("private"));
    await advanceTriggerLoop();

    expect(agentRun).toHaveBeenCalledOnce();
    expect(agentRun.mock.calls[0]?.[0].input.messages[0]?.content).toEqual([{ type: kind }]);
  });

  test("将 JSON 卡片原样作为独立块交给 Agent", async () => {
    const { loop } = createHarness(agent);
    const json = '{"app":"com.example.card","meta":{"title":"示例卡片"}}';
    const message = createTextMessage("看看这个", true);
    message.unifiedMessages.push({ type: "json", data: { json } });
    loop.getBot("private:json-card").enqueue(message, createContext("private"));
    await advanceTriggerLoop();

    expect(agentRun.mock.calls[0]?.[0].input.messages[0]?.content).toEqual([
      { type: "text", text: "看看这个" },
      { type: "card", json },
    ]);
  });
});

describe("队列批次及用户身份", () => {
  setupTimers();

  test("运行中的 steering 仅消费一次，后续消息进入下一正常批次", async () => {
    let finishFirst!: () => void;
    const holdFirst = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    let steeringDone!: () => void;
    const steeringFinished = new Promise<void>((resolve) => {
      steeringDone = resolve;
    });
    let steeringPrompt: Awaited<ReturnType<Parameters<Agent["run"]>[0]["nextPrompt"]>>;
    let duplicatePrompt: Awaited<ReturnType<Parameters<Agent["run"]>[0]["nextPrompt"]>>;
    const runMock = vi.fn<Agent["run"]>(async ({ nextPrompt }) => {
      if (runMock.mock.calls.length !== 1) return;
      await holdFirst;
      steeringPrompt = await nextPrompt();
      duplicatePrompt = await nextPrompt();
      steeringDone();
    });
    const { loop } = createHarness({ run: runMock });
    const ctx = createContext("private");

    loop.getBot("private:steering").enqueue(createTextMessage("首批", true), ctx);
    await advanceTriggerLoop();
    const steeringMessage = createImageMessage("https://example.test/steering.png", true);
    steeringMessage.unifiedMessages.unshift({ type: "text", text: "运行中插入" });
    loop.getBot("private:steering").enqueue(steeringMessage, ctx);
    await advanceTriggerLoop();
    finishFirst();
    await steeringFinished;

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(steeringPrompt?.messages[0]?.content).toEqual([
      { type: "text", text: "运行中插入" },
      { type: "image", path: `cache/${encodeURIComponent("https://example.test/steering.png")}.png` },
    ]);
    expect(duplicatePrompt).toBeUndefined();
    expect(runMock.mock.calls[0]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "text", text: "首批" }],
    ]);

    loop.getBot("private:steering").enqueue(createTextMessage("下一批", true), ctx);
    await advanceTriggerLoop();
    expect(runMock).toHaveBeenCalledTimes(2);
    expect(runMock.mock.calls[1]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "text", text: "下一批" }],
    ]);
  });

  test("群聊非 @ 消息不触发 Agent，@ 后同批保留原消息", async () => {
    const { loop } = createHarness(agent);
    const ctx = createContext("group");
    const bot = loop.getBot("group:trigger");
    bot.enqueue(createTextMessage("不触发"), ctx);
    await advanceTriggerLoop();
    expect(agentRun).not.toHaveBeenCalled();

    bot.enqueue(createTextMessage("@机器人", true), ctx);
    await advanceTriggerLoop();
    expect(agentRun).toHaveBeenCalledOnce();
    expect(agentRun.mock.calls[0]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "text", text: "不触发" }],
      [{ type: "text", text: "@机器人" }],
    ]);
  });

  test("处理批次失败时向用户发送简短反馈", async () => {
    agentRun.mockRejectedValueOnce(new Error("内部错误"));
    const { loop } = createHarness(agent);
    const ctx = createContext("private");

    loop.getBot("private:error-feedback").enqueue(createTextMessage("你好", true), ctx);
    await advanceTriggerLoop();
    await Promise.resolve();

    expect(ctx.reply).toHaveBeenCalledWith(["处理失败：内部错误"]);
    expect(loop.stats()).toMatchObject({ failedTurns: 1, completedTurns: 0, activeTurns: 0 });
  });

  test("等待媒体下载时收到新消息，会重新防抖并合并消息", async () => {
    let finishDownload!: (result: { realPath: string; fileName: string }) => void;
    const { loop, download, workspace } = createHarness(agent);
    download.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDownload = resolve;
        }),
    );
    const ctx = createContext("group");
    const bot = loop.getBot("group:download-race");
    bot.enqueue(createImageMessage("https://example.test/slow.png", true), ctx);
    await advanceTriggerLoop();
    expect(agentRun).not.toHaveBeenCalled();

    bot.enqueue(createTextMessage("下载期间的新消息"), ctx);
    finishDownload({ realPath: `${workspace.root}/cache/slow.png`, fileName: "slow.png" });
    await advanceTriggerLoop();

    expect(agentRun).toHaveBeenCalledOnce();
    expect(agentRun.mock.calls[0]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "image", path: "cache/slow.png" }],
      [{ type: "text", text: "下载期间的新消息" }],
    ]);
  });

  test("输入保留真实用户身份和时间，并且无 userId 的引用不伪造原作者", async () => {
    const { loop } = createHarness(agent);
    const message = createTextMessage("新消息", true);
    message.userId = "real&<\"'user";
    message.nickname = "昵称&<\"'人";
    message.unifiedMessages.unshift({
      type: "reply",
      data: { nickname: "标题&<\"'文", segments: [{ type: "text", text: "旧消息" }] },
    });
    loop.getBot("private:identity").enqueue(message, createContext("private"));
    await advanceTriggerLoop();

    expect(agentRun.mock.calls[0]?.[0].input.messages).toEqual([
      {
        sender: { id: message.userId, nickname: message.nickname },
        time: message.date,
        content: [
          { type: "reply", sender: { nickname: "标题&<\"'文" }, content: [{ type: "text", text: "旧消息" }] },
          { type: "text", text: "新消息" },
        ],
      },
    ]);
  });
});

describe("Agent 接入与调度器停止", () => {
  setupTimers();

  test("未接入 Agent 时不触发；接入后补触发积压的触发消息", async () => {
    const { loop, setAgent } = createHarness(undefined);
    const ctx = createContext("private");
    const bot = loop.getBot("private:no-agent");
    bot.enqueue(createTextMessage("@机器人", true), ctx);
    await advanceTriggerLoop();
    expect(agentRun).not.toHaveBeenCalled();
    expect(loop.stats()).toMatchObject({ sessions: 1, pendingMessages: 1, completedTurns: 0 });

    setAgent(agent);
    loop.retrigger();
    await advanceTriggerLoop();
    expect(agentRun).toHaveBeenCalledOnce();
    expect(agentRun.mock.calls[0]?.[0].input.messages.map((message) => message.content)).toEqual([
      [{ type: "text", text: "@机器人" }],
    ]);
    expect(loop.stats()).toMatchObject({ pendingMessages: 0, completedTurns: 1 });
  });

  test("队满丢弃最旧消息并计数；调整容量立即收紧队列", () => {
    const { loop } = createHarness(agent, { max_queue: 2 });
    const ctx = createContext("group");
    const bot = loop.getBot("group:overflow");
    bot.enqueue(createTextMessage("1"), ctx);
    bot.enqueue(createTextMessage("2"), ctx);
    bot.enqueue(createTextMessage("3"), ctx);
    expect(loop.stats()).toMatchObject({ droppedMessages: 1, pendingMessages: 2 });

    loop.configure({ debounce_ms: debounceMs, max_queue: 1, preprocess_group_media: true });
    expect(loop.stats()).toMatchObject({ droppedMessages: 2, pendingMessages: 1 });
  });

  test("停用调度器后不再触发，并中止运行中的 Agent", async () => {
    let receivedSignal: AbortSignal | undefined;
    const runMock = vi.fn<Agent["run"]>(async ({ signal }) => {
      receivedSignal = signal;
      await new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve(), { once: true }));
    });
    const { loop } = createHarness({ run: runMock });
    const ctx = createContext("private");
    const bot = loop.getBot("private:stop");
    bot.enqueue(createTextMessage("你好", true), ctx);
    await advanceTriggerLoop();
    expect(receivedSignal?.aborted).toBe(false);

    bot.enqueue(createTextMessage("停用前到达", true), ctx);
    loop.stop();
    await advanceTriggerLoop();
    expect(receivedSignal?.aborted).toBe(true);
    expect(runMock).toHaveBeenCalledOnce();
    expect(loop.stats()).toMatchObject({ activeTurns: 0 });
  });
});
