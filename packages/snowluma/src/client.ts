import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { SnowLumaApiError } from "./errors.ts";
import { isSnowLumaUin } from "./process.ts";
import {
  AccountConnectionsSchema,
  ConfigApplyResultSchema,
  OneBotConfigSchema,
  ProcessSchema,
  type SnowLumaOneBotConfig,
} from "./schemas.ts";

export interface SnowLumaApiOptions {
  baseUrl?: string;
  password?: string;
  sessionToken?: string;
  /** 启用 2FA 时由宿主获取当前 TOTP，刷新凭证时会重新调用。 */
  getTotp?: () => string | Promise<string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}

const LoginSchema = z.object({
  success: z.boolean(),
  token: z.string().min(1).optional(),
  mustChangePassword: z.boolean().optional(),
  needsTotp: z.boolean().optional(),
});

function validateUin(uin: string) {
  if (!isSnowLumaUin(uin)) throw new Error("无效的 QQ 账号");
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new SnowLumaApiError("SnowLuma 响应格式不正确", "invalid-response");
  return parsed.data;
}

export async function createSnowLumaApi(options: SnowLumaApiOptions) {
  const baseUrl = new URL(options.baseUrl ?? "http://127.0.0.1:5099");
  if (
    !["http:", "https:"].includes(baseUrl.protocol) ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    throw new Error("SnowLuma baseUrl 必须是无凭证、查询参数和片段的 HTTP(S) 地址");
  }
  if (!options.password && !options.sessionToken) throw new Error("需要 WebUI password 或 sessionToken");
  const timeoutMs = options.timeoutMs ?? 5_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs 必须为正整数");
  const fetcher = options.fetch ?? globalThis.fetch;
  let token = options.sessionToken ?? "";
  let refreshPromise: Promise<void> | undefined;

  const request = async (
    method: string,
    path: string,
    body?: unknown,
    auth = true,
    requestSignal?: AbortSignal,
  ): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([
      timeout,
      ...(options.signal ? [options.signal] : []),
      ...(requestSignal ? [requestSignal] : []),
    ]);
    signal.throwIfAborted();
    let response: Response;
    let data: unknown;
    try {
      response = await fetcher(`${baseUrl.href.replace(/\/$/, "")}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(auth ? { "x-snowluma-token": token } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
        redirect: "error",
      });
      const text = await response.text();
      try {
        data = JSON.parse(text);
      } catch {
        throw new SnowLumaApiError(`${method} ${path} 返回非 JSON 响应`, "invalid-response", response.status);
      }
    } catch (error) {
      if (error instanceof SnowLumaApiError) throw error;
      options.signal?.throwIfAborted();
      requestSignal?.throwIfAborted();
      // 不把可能包含 token、密码或代理凭证的网络错误原文向外传递。
      throw new SnowLumaApiError(`${method} ${path} 请求失败或超时`, "network");
    }
    const flags = z
      .object({
        success: z.boolean().optional(),
        consentRequired: z.boolean().optional(),
        mustChangePassword: z.boolean().optional(),
      })
      .safeParse(data);
    if (flags.success && flags.data.consentRequired) {
      throw new SnowLumaApiError(
        "请在 SnowLuma WebUI 阅读并确认用户协议与隐私政策",
        "consent-required",
        response.status,
      );
    }
    if (flags.success && flags.data.mustChangePassword) {
      throw new SnowLumaApiError(
        "请在 SnowLuma WebUI 修改初始密码后重新连接",
        "password-change-required",
        response.status,
      );
    }
    if (!response.ok) {
      throw new SnowLumaApiError(
        `${method} ${path} 失败 (HTTP ${response.status})`,
        response.status === 401 ? "authentication" : "http",
        response.status,
      );
    }
    if (flags.success && flags.data.success === false && path !== "/api/login") {
      throw new SnowLumaApiError(`${method} ${path} 操作失败`, "operation-failed", response.status);
    }
    return data;
  };

  const login = async () => {
    if (!options.password) throw new SnowLumaApiError("WebUI 会话已失效，需要重新提供凭证", "authentication", 401);
    const totp = await options.getTotp?.();
    const result = parse(
      LoginSchema,
      await request(
        "POST",
        "/api/login",
        {
          password: options.password,
          ...(totp ? { totp } : {}),
        },
        false,
      ),
    );
    if (result.needsTotp) throw new SnowLumaApiError("WebUI 登录需要双重验证码", "totp-required");
    if (!result.success || !result.token) throw new SnowLumaApiError("SnowLuma WebUI 登录失败", "authentication");
    token = result.token;
  };

  const authenticated = async (
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const usedToken = token;
    try {
      return await request(method, path, body, true, signal);
    } catch (error) {
      if (!(error instanceof SnowLumaApiError) || error.status !== 401 || !options.password) throw error;
      if (usedToken === token) {
        refreshPromise ??= login().finally(() => {
          refreshPromise = undefined;
        });
        await refreshPromise;
      }
      return await request(method, path, body, true, signal);
    }
  };

  if (!token) await login();

  const processAction = async (pid: number, action: string) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid > 4_194_304) throw new Error("无效的 QQ 进程 PID");
    const result = parse(
      z.object({ success: z.literal(true), process: ProcessSchema }),
      await authenticated("POST", `/api/processes/${pid}/${action}`),
    );
    return result.process;
  };

  return {
    baseUrl: baseUrl.href,
    async getStatus() {
      return parse(z.object({ status: z.literal("running") }), await authenticated("GET", "/api/status"));
    },
    async listProcesses(signal?: AbortSignal) {
      return parse(
        z.object({ list: z.array(ProcessSchema) }),
        await authenticated("GET", "/api/processes", undefined, signal),
      ).list;
    },
    loadProcess: (pid: number) => processAction(pid, "load"),
    unloadProcess: (pid: number) => processAction(pid, "unload"),
    refreshProcess: (pid: number) => processAction(pid, "refresh"),
    async listAccounts() {
      return parse(
        z.object({ list: z.array(z.object({ uin: z.string(), nickname: z.string() })) }),
        await authenticated("GET", "/api/qq-list"),
      ).list;
    },
    async getConnections(signal?: AbortSignal) {
      return parse(
        z.object({ list: z.array(AccountConnectionsSchema) }),
        await authenticated("GET", "/api/connections", undefined, signal),
      ).list;
    },
    async getOneBotConfig(uin: string) {
      validateUin(uin);
      return parse(z.object({ config: OneBotConfigSchema }), await authenticated("GET", `/api/config/${uin}`)).config;
    },
    async setOneBotConfig(uin: string, config: SnowLumaOneBotConfig) {
      validateUin(uin);
      return parse(
        ConfigApplyResultSchema,
        await authenticated("POST", `/api/config/${uin}`, OneBotConfigSchema.parse(config)),
      );
    },
  };
}

export type SnowLumaApi = Awaited<ReturnType<typeof createSnowLumaApi>>;

export interface WaitForSnowLumaOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

/** 本地账号识别仅表示已识别出账号；必须等待实际 IPC 会话进入 `online` 状态。 */
export async function waitForSnowLumaOnline(
  api: SnowLumaApi,
  pid: number,
  uin: string,
  options: WaitForSnowLumaOptions = {},
) {
  validateUin(uin);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const interval = options.pollIntervalMs ?? 500;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || !Number.isInteger(interval) || interval <= 0)
    throw new Error("等待时长和轮询间隔必须为正整数");
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("无效的 QQ 进程 PID");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    while (true) {
      signal.throwIfAborted();
      const process = (await api.listProcesses(signal)).find((entry) => entry.pid === pid);
      if (!process) throw new Error(`QQ 进程 ${pid} 已不存在`);
      if (isSnowLumaUin(process.uin) && process.uin !== uin) throw new Error("QQ 进程登录的账号与目标账号不一致");
      if (process.status === "error") throw new Error(`QQ 进程 ${pid} 的 Hook 加载失败，请检查 SnowLuma 日志`);
      if (process.status === "online" && process.connected && process.loggedIn && process.uin === uin) return process;
      await delay(interval, undefined, { signal });
    }
  } catch (error) {
    options.signal?.throwIfAborted();
    if (timeout.aborted) throw new Error("等待 SnowLuma 账号上线超时");
    throw error;
  }
}
