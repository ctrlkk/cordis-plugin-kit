import { expect, test } from "vitest";
import { createAgentCapabilities } from "../src/agent-capabilities.ts";

test("按注册顺序返回独立的能力列表，并拒绝重名", () => {
  const capabilities = createAgentCapabilities();
  const first = { name: "z" };
  const second = { name: "a" };
  expect(capabilities.list()).toEqual([]);

  const unregister = capabilities.register(first);
  const snapshot = capabilities.list();
  capabilities.register(second);
  expect(() => capabilities.register({ name: first.name })).toThrow("已注册");
  expect(capabilities.list()).toEqual([first, second]);
  expect(capabilities.list()[0]).toBe(first);
  expect(snapshot).toEqual([first]);

  snapshot.pop();
  expect(capabilities.list()).toEqual([first, second]);
  unregister();
  expect(capabilities.list()).toEqual([second]);
});

test("旧的注销函数不会删除重新注册的同名能力", () => {
  const capabilities = createAgentCapabilities();
  const capability = { name: "memory" };
  const unregister = capabilities.register(capability);
  unregister();
  unregister();
  expect(capabilities.list()).toEqual([]);

  const replacement = { name: capability.name };
  const unregisterReplacement = capabilities.register(replacement);
  unregister();
  expect(capabilities.list()[0]).toBe(replacement);
  unregisterReplacement();

  const unregisterAgain = capabilities.register(capability);
  unregister();
  expect(capabilities.list()[0]).toBe(capability);
  unregisterAgain();
  expect(capabilities.list()).toEqual([]);
});
