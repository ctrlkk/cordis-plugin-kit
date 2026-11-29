import { expect, test, vi } from "vitest";
import { handleCommand } from "../src/command.ts";

const context = (rawText: string, isAdmin = true) => ({
  rawText,
  isAdmin,
  latency: 12,
  reply: vi.fn(async (_message: string) => undefined),
});

test("帮助只展示现有指令", async () => {
  const ctx = context("/help");
  expect(await handleCommand(ctx)).toBe(true);
  expect(ctx.reply).toHaveBeenCalledWith("可用指令：\n/help 查看帮助\n/ping 检查存活");
});

test("管理员可检查存活，普通用户不能执行管理指令", async () => {
  const ping = context("/ping");
  expect(await handleCommand(ping)).toBe(true);
  expect(ping.reply).toHaveBeenCalledWith("pong (12ms)");
  expect(await handleCommand(context("/help", false))).toBe(false);
});

test("普通消息不拦截", async () => {
  const ctx = context("你好");
  expect(await handleCommand(ctx)).toBe(false);
  expect(ctx.reply).not.toHaveBeenCalled();
});
