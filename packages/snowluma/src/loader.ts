import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { createSnowLumaApi, type SnowLumaApi, waitForSnowLumaOnline } from "./client.ts";
import { configureOneBotWebSocket, createEmptyOneBotConfig } from "./config.ts";
import { assertSnowLumaInstallation } from "./download.ts";
import { noopLogger, type SnowLumaLogger } from "./logger.ts";
import { getSnowLumaProcessUin } from "./process.ts";

export interface SnowLumaConfig {
  /** 已解压的完整发行目录；启动时不会自动下载。 */
  snowlumaDir: string;
  /** 独立工作目录，用于存放配置、数据和日志。 */
  runtimeDir: string;
  /** 首次启动用于初始化凭证；已有目录必须提供原来的密码。 */
  webuiPassword: string;
  webuiPort?: number;
  /** 不提供时优先使用发行包内置 Node，否则使用当前 Node。 */
  nodePath?: string;
  /** 子进程可继承的环境；缺省时沿用当前进程环境。 */
  env?: NodeJS.ProcessEnv;
  /** 只有宿主运营者已阅读并同意协议后才能显式设置为 true。 */
  acceptEula?: boolean;
  acceptPrivacy?: boolean;
  getTotp?: () => string | Promise<string>;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
  signal?: AbortSignal;
  logger?: SnowLumaLogger;
}

/** 预检指定端口或分配临时端口；释放后仍存在常规的端口竞争窗口。 */
async function acquirePort(port = 0): Promise<number> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("端口必须为 0–65535 的整数");
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("无法分配端口"));
        return;
      }
      server.close((error) => (error ? reject(error) : resolvePort(address.port)));
    });
  });
}

function buildEnvironment(config: SnowLumaConfig, directory: string, port: number) {
  const env = { ...(config.env ?? process.env) };
  // 不继承宿主其他 SnowLuma 实例的端口、开发鉴权或协议确认状态。
  for (const key of Object.keys(env)) {
    if (key.startsWith("SNOWLUMA_")) delete env[key];
  }
  return {
    ...env,
    // 直接启动工作进程，避免官方更新包装器再创建不受宿主管理的子进程。
    SNOWLUMA_UPDATE_ROOT: directory,
    SNOWLUMA_WEBUI_PORT: String(port),
    SNOWLUMA_WEBUI_HOST: "127.0.0.1",
    SNOWLUMA_WEBUI_TLS: "0",
    SNOWLUMA_HOOK_AUTOLOAD: "0",
    SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD: config.webuiPassword,
    ...(config.acceptEula === true ? { SNOWLUMA_ACCEPT_EULA: "1" } : {}),
    ...(config.acceptPrivacy === true ? { SNOWLUMA_ACCEPT_PRIVACY: "1" } : {}),
  };
}

function redactOutput(line: string, password: string) {
  return line
    .replaceAll(password, "***")
    .replace(/([?&](?:token|access_token|password|credential)=)[^&\s]+/gi, "$1***")
    .replace(/(Bearer\s+)\S+/gi, "$1***")
    .slice(0, 4000);
}

export interface SnowLumaExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface SnowLumaInstance {
  pid: number;
  webuiPort: number;
  webuiUrl: string;
  api: SnowLumaApi;
  signal: AbortSignal;
  exited: Promise<SnowLumaExit>;
  stop(): Promise<void>;
}

async function stopProcess(proc: ChildProcess, exited: Promise<SnowLumaExit>, timeoutMs: number) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  if (proc.connected) {
    proc.send("shutdown", () => {});
  } else {
    proc.kill("SIGTERM");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completed = await Promise.race([
      exited.then(() => true),
      new Promise<false>((resolveTimeout) => {
        timer = setTimeout(() => resolveTimeout(false), timeoutMs);
      }),
    ]);
    if (!completed) {
      proc.kill("SIGKILL");
      clearTimeout(timer);
      await Promise.race([
        exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("无法停止 SnowLuma 工作进程")), 2_000);
        }),
      ]);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 仅启动 SnowLuma，不创建 QQ、不自动注入，不注册宿主的全局退出事件。 */
export async function launchSnowLuma(config: SnowLumaConfig): Promise<SnowLumaInstance> {
  config.signal?.throwIfAborted();
  if (config.webuiPassword.length < 8) throw new Error("WebUI 密码至少需要 8 个字符");
  const startupTimeoutMs = config.startupTimeoutMs ?? 30_000;
  const stopTimeoutMs = config.stopTimeoutMs ?? 8_000;
  if (
    !Number.isInteger(startupTimeoutMs) ||
    startupTimeoutMs <= 0 ||
    !Number.isInteger(stopTimeoutMs) ||
    stopTimeoutMs <= 0
  ) {
    throw new Error("启动和停止超时必须为正整数");
  }
  const directory = resolve(config.snowlumaDir);
  const runtimeDir = resolve(config.runtimeDir);
  assertSnowLumaInstallation(directory);
  const bundledNode = join(directory, process.platform === "win32" ? "node.exe" : "node");
  const nodePath = config.nodePath
    ? resolve(config.nodePath)
    : existsSync(bundledNode)
      ? bundledNode
      : process.execPath;
  const webuiPort = await acquirePort(config.webuiPort);
  config.signal?.throwIfAborted();
  await mkdir(join(runtimeDir, "config"), { recursive: true });
  try {
    // 新目录默认不开额外的 3000/3001 监听；已有配置绝不覆盖。
    await writeFile(join(runtimeDir, "config", "onebot.json"), JSON.stringify(createEmptyOneBotConfig(), null, 2), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const logger = config.logger ?? noopLogger;
  const proc = fork(join(directory, "index.mjs"), [], {
    cwd: runtimeDir,
    execPath: nodePath,
    execArgv: [],
    env: buildEnvironment(config, directory, webuiPort),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  const lifetime = new AbortController();
  const exited = new Promise<SnowLumaExit>((resolveExit) => {
    proc.once("exit", (code, signal) => {
      lifetime.abort(new Error(`SnowLuma 已退出 (code=${code}, signal=${signal})`));
      logger.info({ code, signal }, "SnowLuma 工作进程退出");
      resolveExit({ code, signal });
    });
    proc.once("error", () => {
      lifetime.abort(new Error("无法启动 SnowLuma 工作进程"));
      resolveExit({ code: null, signal: null });
    });
  });
  const signal: AbortSignal = config.signal ? AbortSignal.any([config.signal, lifetime.signal]) : lifetime.signal;
  for (const stream of [proc.stdout!, proc.stderr!]) {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => logger.trace({ line: redactOutput(line, config.webuiPassword) }, "SnowLuma 输出"));
  }
  let stopPromise: Promise<void> | undefined;
  const stop = () => {
    if (!stopPromise) stopPromise = stopProcess(proc, exited, stopTimeoutMs);
    return stopPromise;
  };
  const onAbort = () => {
    void stop().catch(() => {});
  };
  config.signal?.addEventListener("abort", onAbort, { once: true });
  void exited.then(() => config.signal?.removeEventListener("abort", onAbort));
  const baseUrl = `http://127.0.0.1:${webuiPort}`;
  try {
    await new Promise<void>((resolveReady, rejectReady) => {
      const cleanup = () => {
        clearTimeout(timer);
        proc.off("message", onMessage);
        signal.removeEventListener("abort", onFailure);
      };
      const onFailure = () => {
        cleanup();
        rejectReady(signal.reason);
      };
      const onMessage = (message: unknown) => {
        if (message !== "ready") return;
        cleanup();
        resolveReady();
      };
      const timer = setTimeout(() => {
        cleanup();
        rejectReady(new Error("等待 SnowLuma 工作进程就绪超时"));
      }, startupTimeoutMs);
      proc.on("message", onMessage);
      signal.addEventListener("abort", onFailure, { once: true });
      if (signal.aborted) onFailure();
    });
    const api = await createSnowLumaApi({
      baseUrl,
      password: config.webuiPassword,
      signal,
      timeoutMs: Math.min(startupTimeoutMs, 5_000),
      ...(config.getTotp ? { getTotp: config.getTotp } : {}),
    });
    await api.getStatus();
    logger.info({ pid: proc.pid, port: webuiPort }, "SnowLuma WebUI 已就绪");
    return { pid: proc.pid!, webuiPort, webuiUrl: `${baseUrl}/`, api, signal, exited, stop };
  } catch (error) {
    try {
      await stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "SnowLuma 启动失败，且未能完成进程清理");
    }
    throw error;
  }
}

export interface StartBuiltinSnowLumaOptions extends SnowLumaConfig {
  qqId: string;
  /** 用户明确选择的、已运行的 QQ 主进程；不自动猜测目标。 */
  qqPid: number;
  wsPort?: number;
  accessToken?: string;
  loginTimeoutMs?: number;
  onWebUiReady?: (url: string) => void;
}

/** 写入账号级 WS 配置 → 加载指定 PID → 等待账号和网络适配器真实就绪。 */
export async function connectSnowLumaAccount(
  api: SnowLumaApi,
  options: Pick<StartBuiltinSnowLumaOptions, "qqId" | "qqPid" | "wsPort" | "accessToken" | "loginTimeoutMs" | "signal">,
) {
  options.signal?.throwIfAborted();
  const target = (await api.listProcesses(options.signal)).find((entry) => entry.pid === options.qqPid);
  if (!target) throw new Error("未找到指定的 QQ 主进程");
  const detectedUin = getSnowLumaProcessUin(target);
  if (detectedUin && detectedUin !== options.qqId) throw new Error("指定 QQ 进程的账号与 qqId 不一致");
  const port = await acquirePort(options.wsPort);
  const connection = configureOneBotWebSocket(await api.getOneBotConfig(options.qqId), {
    port,
    ...(options.accessToken !== undefined ? { accessToken: options.accessToken } : {}),
  });
  const applied = await api.setOneBotConfig(options.qqId, connection.config);
  if (!applied.saved || (applied.online && !applied.applied))
    throw new Error("OneBot 配置未成功应用，请检查 SnowLuma 网络节点状态");
  if (!target.injected) await api.loadProcess(options.qqPid);
  else if (!target.connected) await api.refreshProcess(options.qqPid);
  await waitForSnowLumaOnline(api, options.qqPid, options.qqId, {
    ...(options.loginTimeoutMs !== undefined ? { timeoutMs: options.loginTimeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const deadline = Date.now() + 10_000;
  while (true) {
    options.signal?.throwIfAborted();
    const account = (await api.getConnections(options.signal)).find((entry) => entry.uin === options.qqId);
    const adapter = account?.adapters.find((entry) => entry.name === connection.name && entry.kind === "wsServer");
    if (adapter?.status === "ok") return { wsUrl: connection.wsUrl, accessToken: connection.accessToken };
    if (adapter && ["down", "disabled", "degraded"].includes(adapter.status))
      throw new Error("OneBot WebSocket 节点未就绪，请检查端口与 SnowLuma 日志");
    if (Date.now() >= deadline) throw new Error("等待 OneBot WebSocket 节点就绪超时");
    await delay(200, undefined, options.signal ? { signal: options.signal } : {});
  }
}

export interface BuiltinSnowLumaInstance extends SnowLumaInstance {
  wsUrl: string;
  accessToken: string;
  qqId: string;
  qqPid: number;
}

export async function startBuiltinSnowLuma(options: StartBuiltinSnowLumaOptions): Promise<BuiltinSnowLumaInstance> {
  const instance = await launchSnowLuma(options);
  try {
    options.onWebUiReady?.(instance.webuiUrl);
    const connection = await connectSnowLumaAccount(instance.api, { ...options, signal: instance.signal });
    return { ...instance, ...connection, qqId: options.qqId, qqPid: options.qqPid };
  } catch (error) {
    try {
      await instance.stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "SnowLuma 账号接入失败，且未能完成进程清理");
    }
    throw error;
  }
}
