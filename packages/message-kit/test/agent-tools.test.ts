import { expect, test } from "vitest";
import { createAgentTools } from "../src/agent-tools.ts";

test("按注册顺序返回独立的工具列表，并拒绝重名", () => {
  const tools = createAgentTools();
  const first = { name: "z_tool", execute: () => {} };
  const second = { name: "a_tool", execute: () => {} };
  expect(tools.list()).toEqual([]);

  const unregister = tools.register(first);
  const snapshot = tools.list();
  tools.register(second);
  expect(() => tools.register({ name: first.name, execute: () => {} })).toThrow("已注册");
  expect(tools.list()).toEqual([first, second]);
  expect(tools.list()[0]).toBe(first);
  expect(snapshot).toEqual([first]);

  snapshot.pop();
  expect(tools.list()).toEqual([first, second]);
  unregister();
  expect(tools.list()).toEqual([second]);
});

test("旧的注销函数不会删除重新注册的同名工具", () => {
  const tools = createAgentTools();
  const tool = { name: "web_search", execute: () => {} };
  const unregister = tools.register(tool);
  unregister();
  unregister();
  expect(tools.list()).toEqual([]);

  const replacement = { name: tool.name, execute: () => {} };
  const unregisterReplacement = tools.register(replacement);
  unregister();
  expect(tools.list()[0]).toBe(replacement);
  unregisterReplacement();

  const unregisterAgain = tools.register(tool);
  unregister();
  expect(tools.list()[0]).toBe(tool);
  unregisterAgain();
  expect(tools.list()).toEqual([]);
});
