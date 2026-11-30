import { expect, test } from "vitest";
import { createAgentContext } from "../src/agent-context.ts";

test("按注册顺序返回独立的提供者列表，并拒绝重名", () => {
  const context = createAgentContext();
  const first = { name: "z" };
  const second = { name: "a" };
  expect(context.providers()).toEqual([]);

  const unregister = context.register(first);
  const snapshot = context.providers();
  context.register(second);
  expect(() => context.register({ name: first.name })).toThrow("已注册");
  expect(context.providers()).toEqual([first, second]);
  expect(context.providers()[0]).toBe(first);
  expect(snapshot).toEqual([first]);

  snapshot.pop();
  expect(context.providers()).toEqual([first, second]);
  unregister();
  expect(context.providers()).toEqual([second]);
});

test("旧的注销函数不会删除重新注册的同名提供者", () => {
  const context = createAgentContext();
  const provider = { name: "memory" };
  const unregister = context.register(provider);
  unregister();
  unregister();
  expect(context.providers()).toEqual([]);

  const replacement = { name: provider.name };
  const unregisterReplacement = context.register(replacement);
  unregister();
  expect(context.providers()[0]).toBe(replacement);
  unregisterReplacement();

  const unregisterAgain = context.register(provider);
  unregister();
  expect(context.providers()[0]).toBe(provider);
  unregisterAgain();
  expect(context.providers()).toEqual([]);
});
