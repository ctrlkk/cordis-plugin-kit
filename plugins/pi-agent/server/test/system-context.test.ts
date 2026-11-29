import { expect, test, vi } from "vitest";

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(),
  readFile: vi.fn().mockResolvedValue("长期记忆"),
  writeFile: vi.fn(),
}));

import { injectSystemContext } from "../src/system-context.ts";

test("仅在动态上下文变化时追加自定义消息并展示工作区相对路径", async () => {
  const session = {
    messages: [] as Array<{ role: string; customType?: string; details?: unknown }>,
    sendCustomMessage: vi.fn(async (message: { customType: string; details: unknown; content: string }) => {
      session.messages.push({ role: "custom", ...message });
    }),
  };
  const logger = { error: vi.fn(), info: vi.fn() };
  const stickersContext = vi.fn().mockResolvedValue({ stickers: [], content: "贴纸上下文" });
  const options = { workspaceRoot: "/workspace", stickersContext, logger: logger as never };

  await injectSystemContext(session as never, options);

  expect(session.sendCustomMessage).toHaveBeenCalledOnce();
  expect(session.sendCustomMessage.mock.calls[0]?.[0]).toMatchObject({
    customType: "system_update",
    display: false,
    content: expect.stringContaining("File: memory/MEMORY.md"),
  });

  await injectSystemContext(session as never, options);
  expect(session.sendCustomMessage).toHaveBeenCalledOnce();

  // 贴纸库变化时重新注入贴纸上下文。
  stickersContext.mockResolvedValue({ stickers: [{ name: "开心" }], content: "新的贴纸" });
  await injectSystemContext(session as never, options);
  expect(session.sendCustomMessage).toHaveBeenCalledTimes(2);
  expect(session.sendCustomMessage.mock.calls[1]?.[0].content).toContain("新的贴纸");
  expect(session.sendCustomMessage.mock.calls[1]?.[0].content).not.toContain("memory_update");
});
