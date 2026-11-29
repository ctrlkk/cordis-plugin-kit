import type { SnowLumaProcess } from "snowluma";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SnowLumaSettings } from "../src/config.ts";

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(),
  consent: vi.fn<(settings: { accept_agreement?: boolean }, signal?: AbortSignal) => Promise<void>>(),
  prepareCredentials:
    vi.fn<(runtimeDir: string, signal?: AbortSignal) => Promise<{ password: string; commit(): Promise<void> }>>(),
  commit: vi.fn<() => Promise<void>>(),
  findQQ: vi.fn(),
  launch: vi.fn(),
  connect: vi.fn(),
  launchQQ: vi.fn(),
  isMain: vi.fn(),
}));
vi.mock("snowluma", async (original) => ({
  ...(await original<typeof import("snowluma")>()),
  ensureSnowLuma: mocks.ensure,
  launchSnowLuma: mocks.launch,
  connectSnowLumaAccount: mocks.connect,
}));
vi.mock("../src/snowluma/qq-launcher.ts", () => ({ launchQQ: mocks.launchQQ, isQQMainProcess: mocks.isMain }));
vi.mock("../src/snowluma/qq-discovery.ts", () => ({ findQQExecutable: mocks.findQQ }));
vi.mock("../src/snowluma/consent.ts", () => ({ ensureSnowLumaConsent: mocks.consent }));
vi.mock("../src/snowluma/credentials.ts", () => ({ prepareSnowLumaCredentials: mocks.prepareCredentials }));

import { openSnowLumaConnection } from "../src/snowluma/snowluma-connection.ts";

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

function entry(pid: number, overrides: Partial<SnowLumaProcess> = {}): SnowLumaProcess {
  return {
    pid,
    name: "QQ",
    path: "",
    injected: false,
    connected: false,
    loggedIn: false,
    uin: "0",
    status: "available",
    error: "",
    method: "",
    account: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.ensure.mockResolvedValue(undefined);
  mocks.consent.mockResolvedValue(undefined);
  mocks.prepareCredentials.mockResolvedValue({ password: "test-webui-password", commit: mocks.commit });
  mocks.commit.mockResolvedValue(undefined);
  mocks.findQQ.mockResolvedValue(process.platform === "win32" ? "C:\\QQ\\QQ.exe" : "/opt/QQ/qq");
  mocks.connect.mockResolvedValue({ wsUrl: "ws://127.0.0.1:31001", accessToken: "test-token" });
  mocks.isMain.mockImplementation(async (pid: number) => pid !== 44 && pid !== 101);
});
afterEach(() => vi.unstubAllEnvs());

function instance(api: object) {
  return {
    pid: 999,
    webuiUrl: "http://127.0.0.1:31002/",
    webuiPort: 31002,
    api,
    signal: new AbortController().signal,
    exited: new Promise<never>(() => {}),
    stop: vi.fn(async () => {}),
  };
}

const options = () => ({ snowlumaDir: "snowluma/app", runtimeDir: "snowluma/runtime", logger });

test("account 模式编排实际选择器：只接入目标主进程，不启动 QQ", async () => {
  const api = {
    listProcesses: vi.fn(async () => [
      entry(11),
      entry(22, { uin: "987654321" }),
      entry(33, { account: { uin: "123456789", nickname: "目标" } }),
      entry(44, { account: { uin: "123456789", nickname: "子进程" } }),
    ]),
    loadProcess: vi.fn(),
  };
  const worker = instance(api);
  mocks.launch.mockResolvedValue(worker);
  const settings = { qq_id: "123456789", accept_agreement: true } as Partial<SnowLumaSettings>;

  const connection = await openSnowLumaConnection(settings as SnowLumaSettings, options());

  expect(connection).toMatchObject({ qqId: "123456789", qqPid: 33 });
  expect(mocks.consent).toHaveBeenCalledExactlyOnceWith(settings, undefined);
  expect(mocks.prepareCredentials).toHaveBeenCalledTimes(1);
  expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({ webuiPassword: "test-webui-password" }));
  expect(mocks.commit).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.launch.mock.invocationCallOrder[0]).toBeLessThan(mocks.commit.mock.invocationCallOrder[0]!);
  expect(mocks.commit.mock.invocationCallOrder[0]).toBeLessThan(mocks.connect.mock.invocationCallOrder[0]!);
  expect(mocks.findQQ).not.toHaveBeenCalled();
  expect(mocks.launchQQ).not.toHaveBeenCalled();
  expect(api.loadProcess).not.toHaveBeenCalled();
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(api, {
    qqId: "123456789",
    qqPid: 33,
    loginTimeoutMs: 120000,
    signal: worker.signal,
  });
  await connection.stop();
  expect(worker.stop).toHaveBeenCalledOnce();
});

test("launch 模式编排实际选择器：只 Hook 本次启动的主进程并按真实账号连接", async () => {
  let loggedIn = false;
  const api = {
    listProcesses: vi.fn(async () => [
      entry(99, { uin: "987654321", status: "online", connected: true, loggedIn: true }),
      entry(
        100,
        loggedIn
          ? { uin: "123456789", status: "online", connected: true, loggedIn: true, injected: true }
          : { account: { uin: "555555555", nickname: "旧缓存，不作为本次登录账号" } },
      ),
      entry(101),
    ]),
    loadProcess: vi.fn(async () => {
      loggedIn = true;
    }),
    refreshProcess: vi.fn(),
  };
  const worker = instance(api);
  const launcher = { pid: 100, getOwnedPids: vi.fn(async () => new Set([100, 101])), dispose: vi.fn() };
  mocks.launch.mockResolvedValue(worker);
  mocks.launchQQ.mockResolvedValue(launcher);
  const settings = { accept_agreement: true } as Partial<SnowLumaSettings>;

  const connection = await openSnowLumaConnection(settings as SnowLumaSettings, options());

  expect(connection).toMatchObject({ qqId: "123456789", qqPid: 100 });
  expect(mocks.consent).toHaveBeenCalledExactlyOnceWith(settings, undefined);
  expect(mocks.prepareCredentials).toHaveBeenCalledTimes(1);
  expect(mocks.launch).toHaveBeenCalledWith(expect.objectContaining({ webuiPassword: "test-webui-password" }));
  expect(mocks.commit).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.launch.mock.invocationCallOrder[0]).toBeLessThan(mocks.commit.mock.invocationCallOrder[0]!);
  expect(mocks.commit.mock.invocationCallOrder[0]).toBeLessThan(mocks.launchQQ.mock.invocationCallOrder[0]!);
  expect(mocks.findQQ).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(mocks.launchQQ).toHaveBeenCalledExactlyOnceWith({
    executable: process.platform === "win32" ? "C:\\QQ\\QQ.exe" : "/opt/QQ/qq",
    signal: worker.signal,
  });
  expect(api.loadProcess).toHaveBeenCalledExactlyOnceWith(100);
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(api, {
    qqId: "123456789",
    qqPid: 100,
    loginTimeoutMs: 120000,
    signal: worker.signal,
  });
  expect(launcher.dispose).toHaveBeenCalledOnce();
  await Promise.all([connection.stop(), connection.stop()]);
  expect(launcher.dispose).toHaveBeenCalledOnce();
  expect(worker.stop).toHaveBeenCalledOnce();
});

test("external 模式校验 ws_url 并直接返回连接目标", async () => {
  const connection = await openSnowLumaConnection(
    { mode: "external", ws_url: "ws://127.0.0.1:3001", token: "tok" } as SnowLumaSettings,
    options(),
  );
  expect(connection).toMatchObject({ wsUrl: "ws://127.0.0.1:3001", accessToken: "tok" });
  expect(mocks.ensure).not.toHaveBeenCalled();
  await connection.stop();

  await expect(
    openSnowLumaConnection({ mode: "external", ws_url: "", token: "" } as SnowLumaSettings, options()),
  ).rejects.toThrow("外置 OneBot 必须同时配置 ws_url 和 token");
  await expect(
    openSnowLumaConnection({ mode: "external", ws_url: "http://x", token: "tok" } as SnowLumaSettings, options()),
  ).rejects.toThrow("必须是无凭据、查询参数和片段的 ws/wss 地址");
});
