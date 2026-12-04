import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connectSnowLumaAccount, createEmptyOneBotConfig, createSnowLumaApi, launchSnowLuma } from "snowluma";
import { expect, onTestFinished, test, vi } from "vitest";
import { qqProcess, temporaryDirectory } from "./helpers.ts";

// 只模拟 SnowLuma 的 IPC 与 HTTP 外壳，不加载任何原生资源或访问 QQ。
const fixture = `
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
const env = process.env;
const mode = env.FATFISH_TEST_SNOWLUMA_MODE;
writeFileSync('fixture.json', JSON.stringify({
  pid: process.pid,
  autoload: env.SNOWLUMA_HOOK_AUTOLOAD,
  eula: env.SNOWLUMA_ACCEPT_EULA,
  privacy: env.SNOWLUMA_ACCEPT_PRIVACY,
  devMode: env.SNOWLUMA_DEV_MODE,
  execArgv: process.execArgv,
}));
if (mode === 'crash') process.exit(7);
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/login') {
    if (mode === 'bad-login') { res.writeHead(401); res.end('{}'); return; }
    res.end(JSON.stringify({ success: true, token: 'session', mustChangePassword: false }));
  } else {
    res.end(JSON.stringify({ status: 'running' }));
  }
});
server.listen(Number(env.SNOWLUMA_WEBUI_PORT), '127.0.0.1', () => {
  console.log(env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD);
  if (mode !== 'no-ready') process.send?.('ready');
});
const shutdown = () => server.close(() => process.exit(0));
process.on('message', message => { if (message === 'shutdown' && mode !== 'ignore-stop') shutdown(); });
process.on('disconnect', shutdown);
`;

async function installation() {
  const directory = temporaryDirectory();
  await mkdir(join(directory, "native"));
  await writeFile(join(directory, "index.mjs"), fixture);
  for (const extension of ["node", process.platform === "win32" ? "dll" : "so"]) {
    await writeFile(join(directory, "native", `snowluma-${process.platform}-${process.arch}.${extension}`), "fixture");
  }
  return directory;
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("启动独立工作进程，默认不注入、不接受协议，日志脱敏并通过 IPC 停机", async () => {
  const runtimeDir = temporaryDirectory();
  const trace = vi.fn();
  const ignore = () => {};
  const signals = process.listenerCount("SIGINT");
  const instance = await launchSnowLuma({
    snowlumaDir: await installation(),
    runtimeDir,
    webuiPassword: "Password!123",
    logger: { trace, debug: ignore, info: ignore, warn: ignore, error: ignore },
  });
  onTestFinished(() => instance.stop());
  expect(instance.webuiPort).toBeGreaterThan(0);
  expect(isAlive(instance.pid)).toBe(true);
  await expect(instance.api.getStatus()).resolves.toEqual({ status: "running" });
  const report = JSON.parse(await readFile(join(runtimeDir, "fixture.json"), "utf8"));
  expect(report).toMatchObject({ autoload: "0", execArgv: [] });
  expect(report.eula).toBeUndefined();
  expect(report.privacy).toBeUndefined();
  expect(report.devMode).toBeUndefined();
  expect(JSON.parse(await readFile(join(runtimeDir, "config", "onebot.json"), "utf8"))).toEqual(
    createEmptyOneBotConfig(),
  );
  expect(JSON.stringify(trace.mock.calls)).not.toContain("Password!123");
  expect(process.listenerCount("SIGINT")).toBe(signals);
  const a = instance.stop();
  expect(instance.stop()).toBe(a);
  await a;
  expect(isAlive(instance.pid)).toBe(false);
  expect(instance.signal.aborted).toBe(true);
  expect(await instance.exited).toEqual({ code: 0, signal: null });
});

test("保留已有配置；协议同意必须显式提供", async () => {
  const runtimeDir = temporaryDirectory();
  await mkdir(join(runtimeDir, "config"));
  await writeFile(join(runtimeDir, "config", "onebot.json"), "existing user config");
  vi.stubEnv("SNOWLUMA_DEV_MODE", "1");
  vi.stubEnv("SNOWLUMA_HOOK_AUTOLOAD", "1");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const instance = await launchSnowLuma({
    snowlumaDir: await installation(),
    runtimeDir,
    webuiPassword: "Password!123",
    acceptEula: true,
    acceptPrivacy: true,
  });
  onTestFinished(() => instance.stop());
  const report = JSON.parse(await readFile(join(runtimeDir, "fixture.json"), "utf8"));
  expect(report).toMatchObject({ eula: "1", privacy: "1", autoload: "0" });
  expect(report.devMode).toBeUndefined();
  expect(await readFile(join(runtimeDir, "config", "onebot.json"), "utf8")).toBe("existing user config");
});

test.each(["crash", "bad-login", "no-ready"])("启动失败时清理工作进程：%s", async (mode) => {
  const runtimeDir = temporaryDirectory();
  vi.stubEnv("FATFISH_TEST_SNOWLUMA_MODE", mode);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await expect(
    launchSnowLuma({
      snowlumaDir: await installation(),
      runtimeDir,
      webuiPassword: "Password!123",
      startupTimeoutMs: mode === "no-ready" ? 200 : 2_000,
      stopTimeoutMs: 500,
    }),
  ).rejects.toThrow();
  const reportPath = join(runtimeDir, "fixture.json");
  if (existsSync(reportPath)) {
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    expect(isAlive(report.pid)).toBe(false);
  }
});

test("优雅停止超时后只强制结束工作进程", async () => {
  vi.stubEnv("FATFISH_TEST_SNOWLUMA_MODE", "ignore-stop");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const instance = await launchSnowLuma({
    snowlumaDir: await installation(),
    runtimeDir: temporaryDirectory(),
    webuiPassword: "Password!123",
    stopTimeoutMs: 20,
  });
  onTestFinished(() => instance.stop());
  await instance.stop();
  expect(isAlive(instance.pid)).toBe(false);
});

test("运行中的取消信号停止自己管理的进程", async () => {
  const controller = new AbortController();
  const instance = await launchSnowLuma({
    snowlumaDir: await installation(),
    runtimeDir: temporaryDirectory(),
    webuiPassword: "Password!123",
    signal: controller.signal,
  });
  onTestFinished(() => instance.stop());
  controller.abort(new Error("cancelled"));
  await instance.exited;
  expect(isAlive(instance.pid)).toBe(false);
});

test("连接账号先写配置再注入，等 WS 实际就绪后才返回", async () => {
  const calls: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    calls.push(`${init?.method} ${path}`);
    if (path === "/api/processes") {
      const injected = calls.some((call) => call.includes("/load"));
      return Response.json({
        list: [
          qqProcess(
            injected
              ? { status: "online", uin: "123456", connected: true, loggedIn: true, injected: true }
              : { account: { uin: "123456", nickname: "test" } },
          ),
        ],
      });
    }
    if (path.endsWith("/load")) return Response.json({ success: true, process: qqProcess({ injected: true }) });
    if (path === "/api/connections")
      return Response.json({
        list: [{ uin: "123456", nickname: "test", adapters: [{ name: "fatfish-ws", kind: "wsServer", status: "ok" }] }],
      });
    if (init?.method === "POST")
      return Response.json({ success: true, saved: true, applied: false, online: false, errors: [] });
    return Response.json({ config: createEmptyOneBotConfig() });
  });
  const api = await createSnowLumaApi({ sessionToken: "session", fetch });
  const result = await connectSnowLumaAccount(api, {
    qqPid: 123,
    qqId: "123456",
    accessToken: "FatFish-test-token!2026",
  });
  expect(result).toMatchObject({ accessToken: "FatFish-test-token!2026" });
  expect(result.wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/$/);
  expect(calls.indexOf("POST /api/config/123456")).toBeLessThan(calls.indexOf("POST /api/processes/123/load"));
});

test("拒绝错误账号，不对其他 QQ 注入或修改配置", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ list: [qqProcess({ account: { uin: "654321", nickname: "other" } })] }),
  );
  const api = await createSnowLumaApi({ sessionToken: "session", fetch });
  await expect(connectSnowLumaAccount(api, { qqPid: 123, qqId: "123456" })).rejects.toThrow(/不一致/);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("已保存但热重载失败时不能谎报连接成功", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/processes") return Response.json({ list: [qqProcess({ uin: "123456" })] });
    if (init?.method === "POST")
      return Response.json({ success: true, saved: true, applied: false, online: true, errors: ["bind failed"] });
    return Response.json({ config: createEmptyOneBotConfig() });
  });
  const api = await createSnowLumaApi({ sessionToken: "session", fetch });
  await expect(connectSnowLumaAccount(api, { qqPid: 123, qqId: "123456" })).rejects.toThrow(/未成功应用/);
  expect(fetch.mock.calls.some(([input]) => String(input).endsWith("/load"))).toBe(false);
});
