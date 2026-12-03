import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { expect, onTestFinished, test, vi } from "vitest";
import { createPiAgent } from "../src/agent.ts";
import { defaults } from "../src/config.ts";
import { createConfiguredModelRuntime } from "../src/pi-runtime.ts";
import { createSessionStore } from "../src/pi-session.ts";

vi.mock("../src/pi-runtime.ts", () => ({ createConfiguredModelRuntime: vi.fn() }));

test("渠道发送失败不会在 Pi 会话文件里追加助手消息", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-reply-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const piDir = join(root, "pi");
  const workspaceRoot = join(root, "workspace");
  const modelRuntime = await ModelRuntime.create({
    authPath: join(piDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const faux = fauxProvider();
  const reply = "模型正常生成的回复";
  faux.setResponses([fauxAssistantMessage(reply)]);
  modelRuntime.registerNativeProvider(faux.provider);
  const model = faux.getModel();
  vi.mocked(createConfiguredModelRuntime).mockResolvedValue({ modelRuntime, model, authSource: undefined });
  const onRun = vi.fn();
  const agent = createPiAgent({
    getSettings: () => ({
      ...defaults,
      enabled: true,
      model: { provider: model.provider, id: model.id, thinking_level: "off" },
    }),
    role: async () => "角色",
    workspace: { root: workspaceRoot, cacheDir: join(workspaceRoot, "cache"), downloadToCache: vi.fn() },
    piDir,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    onRun,
  });
  const sessionId = "test-reply";
  const error = new Error("QQ Bot 请求超时：PUT 文件分片（15000ms）");
  const nextPrompt = vi.fn();

  await expect(
    agent.run({
      sessionId,
      input: { messages: [] },
      onReply: vi.fn().mockRejectedValue(error),
      nextPrompt,
    }),
  ).rejects.toMatchObject({ message: `发送回复失败：${error.message}`, cause: error });

  const session = await createSessionStore(join(piDir, "sessions"), workspaceRoot).open(sessionId);
  const assistantMessages = session
    .getBranch()
    .flatMap((entry) => (entry.type === "message" && entry.message.role === "assistant" ? [entry.message] : []));
  expect(assistantMessages).toMatchObject([{ stopReason: "stop", content: [{ type: "text", text: reply }] }]);
  expect(nextPrompt).not.toHaveBeenCalled();
  expect(onRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed" }));
});
