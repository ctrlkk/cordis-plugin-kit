import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CredentialSynchronizationError, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { CodexAuthorization, CodexAuthStatus, CodexLoginMethod } from "../../shared/config.ts";
import { ChatGPTImageError } from "./chatgpt.ts";

const PROVIDER = "openai-codex";
const STARTUP_TIMEOUT_MS = 30_000;
const LOGIN_TIMEOUT_MS = { browser: 5 * 60_000, device_code: 15 * 60_000 };

type LoginAttempt = {
  id: string;
  controller: AbortController;
  browserAuthorization?: URL;
  submit?: ((url: string) => void) | undefined;
};

export function createCodexAuth(dataDir: string, externalPath?: string) {
  const external = Boolean(externalPath);
  const authPath = externalPath ? resolve(externalPath) : join(dataDir, "pi", "auth.json");
  const shutdown = new AbortController();
  let runtime: Promise<ModelRuntime> | undefined;
  let login: LoginAttempt | undefined;
  let loginError = "";
  let loggingOut = false;

  function getRuntime() {
    if (!runtime) {
      runtime = ModelRuntime.create({
        authPath,
        modelsPath: null,
        refreshOnCreate: false,
        allowModelNetwork: false,
      }).catch((error) => {
        runtime = undefined;
        throw error;
      });
    }
    return runtime;
  }

  async function hasOAuth(signal: AbortSignal): Promise<boolean> {
    try {
      await stat(authPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    signal.throwIfAborted();
    const entries = await (await getRuntime()).listCredentials({ signal });
    return entries.some((entry) => entry.providerId === PROVIDER && entry.type === "oauth");
  }

  async function status(): Promise<CodexAuthStatus> {
    let configured = false;
    let storageError = "";
    try {
      configured = await hasOAuth(AbortSignal.timeout(2000));
    } catch {
      storageError = "无法读取 Pi 授权文件，请检查服务端文件和权限。";
    }
    return { external, configured, login_id: login?.id ?? null, error: storageError || loginError };
  }

  async function accessToken(requestSignal: AbortSignal): Promise<string | undefined> {
    const signal = AbortSignal.any([requestSignal, shutdown.signal]);
    try {
      if (!(await hasOAuth(signal))) return undefined;
      const resolved = await (await getRuntime()).getAuth(PROVIDER, { signal });
      if (resolved?.source === "OAuth" && resolved.auth.apiKey) return resolved.auth.apiKey;
    } catch {
      signal.throwIfAborted();
    }
    throw new ChatGPTImageError(
      external
        ? "无法使用 Pi 的 Codex 授权，请在 Pi 中重新登录或检查授权文件。"
        : "无法使用 Codex 授权，请在 ChatGPT 画图页面重新登录。",
    );
  }

  function startLogin(method: CodexLoginMethod) {
    if (external || shutdown.signal.aborted || login || loggingOut) return null;
    const attempt: LoginAttempt = { id: randomUUID(), controller: new AbortController() };
    const startup = new AbortController();
    const startupTimer = setTimeout(() => startup.abort(), STARTUP_TIMEOUT_MS).unref();
    const timeout = AbortSignal.timeout(LOGIN_TIMEOUT_MS[method]);
    const signal = AbortSignal.any([shutdown.signal, attempt.controller.signal, startup.signal, timeout]);
    const ready = Promise.withResolvers<CodexAuthorization | null>();
    login = attempt;
    loginError = "";

    void (async () => {
      try {
        await (await getRuntime()).login(
          PROVIDER,
          "oauth",
          {
            signal,
            notify(event) {
              if (signal.aborted) return;
              if (event.type === "auth_url" && method === "browser") {
                attempt.browserAuthorization = new URL(event.url);
                ready.resolve({ id: attempt.id, method, url: event.url });
              } else if (event.type === "device_code" && method === "device_code") {
                ready.resolve({ id: attempt.id, method, url: event.verificationUri, user_code: event.userCode });
              } else {
                return;
              }
              clearTimeout(startupTimer);
            },
            async prompt(input) {
              if (input.type === "select") return method;
              if (input.type !== "manual_code" || method !== "browser") {
                throw new Error("不支持的 Codex 授权交互");
              }
              const promptSignal = input.signal ? AbortSignal.any([signal, input.signal]) : signal;
              promptSignal.throwIfAborted();
              const callback = Promise.withResolvers<string>();
              const listener = addAbortListener(promptSignal, () => callback.reject(promptSignal.reason));
              attempt.submit = callback.resolve;
              try {
                return await callback.promise;
              } finally {
                listener[Symbol.dispose]();
                attempt.submit = undefined;
              }
            },
          },
          { agentName: "Cordis" },
        );
      } catch (error) {
        // Pi 可能已经写入凭证，只是后续同步模型状态失败。
        if (
          !(error instanceof CredentialSynchronizationError) &&
          !shutdown.signal.aborted &&
          !attempt.controller.signal.aborted
        ) {
          if (startup.signal.aborted) loginError = "等待 OpenAI 授权服务超时，请重试。";
          else if (timeout.aborted) loginError = "Codex 授权已超时，请重新登录。";
          else if (method === "device_code") {
            loginError = "设备码授权失败。请检查 ChatGPT 安全设置中的 Codex 设备码授权，或使用浏览器登录。";
          } else loginError = "Codex 授权失败，请重新登录。";
        }
      } finally {
        clearTimeout(startupTimer);
        login = undefined;
        ready.resolve(null);
      }
    })();

    return ready.promise;
  }

  function submitCallback(id: string, value: string): "accepted" | "invalid" | "inactive" {
    const attempt = login;
    if (attempt?.id !== id || !attempt.submit || !attempt.browserAuthorization || attempt.controller.signal.aborted) {
      return "inactive";
    }
    const callback = URL.parse(value);
    const redirect = URL.parse(attempt.browserAuthorization.searchParams.get("redirect_uri") ?? "");
    const state = attempt.browserAuthorization.searchParams.get("state");
    if (
      !callback ||
      !redirect ||
      !state ||
      callback.origin !== redirect.origin ||
      callback.pathname !== redirect.pathname ||
      callback.searchParams.get("state") !== state ||
      !callback.searchParams.get("code")
    ) {
      return "invalid";
    }
    const submit = attempt.submit;
    attempt.submit = undefined;
    submit(callback.href);
    return "accepted";
  }

  function cancelLogin(id: string) {
    if (login?.id === id) login.controller.abort();
  }

  async function logout() {
    if (external || login || loggingOut || shutdown.signal.aborted) return false;
    loggingOut = true;
    try {
      await (await getRuntime()).logout(PROVIDER, { signal: shutdown.signal });
    } catch (error) {
      if (!(error instanceof CredentialSynchronizationError)) {
        throw new ChatGPTImageError("无法清除 Codex 授权，请检查服务端授权文件和权限。");
      }
    } finally {
      loggingOut = false;
    }
    loginError = "";
    return true;
  }

  async function stop() {
    shutdown.abort();
    // 刷新中的 refresh token 可能已轮换，等 Pi 将新凭证写回再卸载。
    await runtime?.then((instance) => instance.settleCredentialWrites()).catch(() => {});
  }

  return { status, accessToken, startLogin, submitCallback, cancelLogin, logout, stop };
}
