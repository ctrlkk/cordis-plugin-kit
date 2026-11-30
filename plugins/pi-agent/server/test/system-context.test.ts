import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, test, vi } from "vitest";
import { createSystemContextExtension } from "../src/system-context.ts";

test.each([false, true])("Pi 仅在记忆变化时追加用户级快照（旧会话：%s）", async (legacy) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "pi-agent-system-context-"));
  try {
    const agentDir = join(workspaceRoot, "agent");
    const logger = { error: vi.fn() };
    const onError = vi.fn();
    const stickersContext = vi.fn().mockResolvedValue({ content: "贴纸上下文" });
    const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
    const sessionManager = SessionManager.inMemory(workspaceRoot);
    if (legacy) {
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
      extensionFactories: [createSystemContextExtension({ workspaceRoot, stickersContext, logger: logger as never })],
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
      [
        fauxAssistantMessage(fauxToolCall("read", { path: "memory/MEMORY.md" }), { stopReason: "toolUse" }),
        ...Array.from({ length: 4 }, () => fauxAssistantMessage("收到")),
      ].map((response) => (context) => {
        requests.push(context);
        return response;
      }),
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
    try {
      await session.bindExtensions({ mode: "print", onError });
      const finishTurn = session.agent.finishTurn;
      session.agent.finishTurn = async (turn, signal) => {
        const decision = await finishTurn?.(turn, signal);
        if (turn.toolResults.length > 0) return { action: "end" };
        return decision ?? undefined;
      };
      const systemMessages = () =>
        sessionManager
          .getBranch()
          .slice(legacy ? 1 : 0)
          .flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
      const memoryMessages = () =>
        sessionManager
          .getBranch()
          .filter((entry) => entry.type === "custom_message" && entry.customType === "long_term_memory");
      const memoryPath = join(workspaceRoot, "memory", "MEMORY.md");

      await session.prompt("第一次");
      expect(await readFile(memoryPath, "utf8")).toBe("");
      expect(session.messages.at(-1)).toMatchObject({ role: "toolResult", toolName: "read", isError: false });
      expect(systemMessages()).toHaveLength(1);
      expect(systemMessages()[0]?.sections).toMatchObject({
        current_date: expect.stringContaining("当前时间："),
        sticker_library: expect.stringContaining("贴纸上下文"),
      });
      expect(systemMessages()[0]?.sections?.long_term_memory).toBe(legacy ? null : undefined);
      expect(memoryMessages()).toHaveLength(1);
      const firstRequest = requests[0]!.messages;
      expect(firstRequest.slice(-2)).toMatchObject([
        { role: "user", content: [{ type: "text", text: "第一次" }] },
        { role: "user", content: [{ type: "text", text: expect.stringContaining("File: memory/MEMORY.md") }] },
      ]);

      await session.prompt("内容未变");
      expect(systemMessages()).toHaveLength(1);
      expect(memoryMessages()).toHaveLength(1);
      expect(requests[1]?.messages.slice(0, firstRequest.length)).toEqual(firstRequest);

      stickersContext.mockResolvedValue({ content: "新的贴纸" });
      await session.prompt("贴纸改变");
      expect(systemMessages()).toHaveLength(2);
      expect(systemMessages()[1]?.sections).toEqual({ sticker_library: expect.stringContaining("新的贴纸") });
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
        content: [{ type: "text", text: expect.stringContaining("```md\n\n```") }],
      });
      expect(onError).not.toHaveBeenCalled();
    } finally {
      session.dispose();
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
