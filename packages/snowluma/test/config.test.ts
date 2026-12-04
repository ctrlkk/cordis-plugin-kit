import { configureOneBotWebSocket, createEmptyOneBotConfig, getSnowLumaProcessUin } from "snowluma";
import { expect, test } from "vitest";
import { qqProcess } from "./helpers.ts";

test("真实进程的 uin=0 应回退到本地识别账号，未知账号不能当作有效账号", () => {
  expect(getSnowLumaProcessUin(qqProcess())).toBeUndefined();
  expect(getSnowLumaProcessUin(qqProcess({ account: { uin: "123456", nickname: "test" } }))).toBe("123456");
  expect(getSnowLumaProcessUin(qqProcess({ uin: "654321", account: { uin: "123456", nickname: "test" } }))).toBe(
    "654321",
  );
});

test("生成仅监听本地、带随机令牌的 WS 节点", () => {
  const original = createEmptyOneBotConfig();
  const a = configureOneBotWebSocket(original, { port: 4567 });
  const b = configureOneBotWebSocket(original, { port: 4568 });
  expect(a.config.networks.wsServers[0]).toMatchObject({
    host: "127.0.0.1",
    port: 4567,
    role: "Universal",
    enabled: true,
  });
  expect(a.accessToken.length).toBeGreaterThanOrEqual(32);
  expect(a.accessToken).not.toBe(b.accessToken);
  expect(a.wsUrl).toBe("ws://127.0.0.1:4567/");
  expect(original.networks.wsServers).toEqual([]);
});

test("更新同名节点，保留其他节点、设置与未知字段", () => {
  const first = configureOneBotWebSocket(createEmptyOneBotConfig(), { port: 4567 });
  first.config.custom = { enabled: true };
  first.config.networks.wsServers.push({ ...first.config.networks.wsServers[0]!, name: "other", port: 4569 });
  const next = configureOneBotWebSocket(first.config, { port: 4568, accessToken: "FatFish-custom-token!2026" });
  expect(next.config.networks.wsServers).toHaveLength(2);
  expect(next.config.networks.wsServers[0]?.port).toBe(4568);
  expect(next.config.networks.wsServers[1]?.port).toBe(4569);
  expect(next.config.custom).toEqual({ enabled: true });
  expect(first.config.networks.wsServers[0]?.port).toBe(4567);
});

test("拒绝空令牌、无效端口和跨类型重名", () => {
  const config = createEmptyOneBotConfig();
  expect(() => configureOneBotWebSocket(config, { port: 0 })).toThrow();
  expect(() => configureOneBotWebSocket(config, { port: 4567, accessToken: "" })).toThrow(/令牌|accessToken/);
  config.networks.httpServers.push({
    name: "fatfish-ws",
    port: 3000,
    messageFormat: "array",
    reportSelfMessage: false,
  });
  expect(() => configureOneBotWebSocket(config, { port: 4567 })).toThrow(/名称/);
});
