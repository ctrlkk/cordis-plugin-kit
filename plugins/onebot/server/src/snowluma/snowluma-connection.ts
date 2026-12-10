import type { Logger } from "@deepseek-ai/cordis";
import { connectSnowLumaAccount, ensureSnowLuma, launchSnowLuma, SnowLumaApiError, type SnowLumaExit } from "snowluma";
import type { SnowLumaSettings } from "../config.ts";
import { ensureSnowLumaConsent } from "./consent.ts";
import { prepareSnowLumaCredentials } from "./credentials.ts";
import { SNOWLUMA_LOGIN_TIMEOUT_MS, SNOWLUMA_PASSWORD_ENV } from "./defaults.ts";
import { findQQExecutable } from "./qq-discovery.ts";
import { launchQQ, type QQLaunch } from "./qq-launcher.ts";
import { resolveSnowLumaTarget } from "./snowluma-target.ts";

export type SnowLumaConnection = {
  wsUrl: string;
  accessToken: string;
  webuiUrl?: string;
  exited?: Promise<SnowLumaExit>;
  qqId?: string;
  qqPid?: number;
  stop(): Promise<void>;
};

export interface SnowLumaConnectionOptions {
  /** SnowLuma 发行包与运行目录；均位于插件数据目录内。 */
  snowlumaDir: string;
  runtimeDir: string;
  /** 发行包来源仓库（GitHub 完整链接）；未配置时使用 snowluma 包的默认镜像。 */
  repo?: string;
  expectedSha256?: string;
  /** 缺省时沿用工作台自动下载行为；其他宿主可要求手动安装。 */
  download?: boolean;
  /** SnowLuma 与新启动的 QQ 可继承的环境。 */
  childEnv?: NodeJS.ProcessEnv;
  logger: Pick<Logger, "info" | "warn">;
  /** SnowLuma 管理页面就绪时回调（仅内置模式）。 */
  onWebUiReady?(webuiUrl: string): void;
  signal?: AbortSignal;
}

/** 自动准备运行依赖；协议同意只读取显式配置，不在终端等待确认。 */
export async function openSnowLumaConnection(
  settings: Pick<
    SnowLumaSettings,
    "mode" | "ws_url" | "token" | "qq_mode" | "qq_id" | "accept_agreement" | "snowluma_repo"
  >,
  options: SnowLumaConnectionOptions,
): Promise<SnowLumaConnection> {
  const { logger, signal } = options;
  signal?.throwIfAborted();
  if (settings.mode === "external") {
    if (!settings.ws_url || !settings.token) throw new Error("外置 OneBot 必须同时配置 ws_url 和 token");
    let url: URL;
    try {
      url = new URL(settings.ws_url);
    } catch {
      throw new Error("ws_url 必须是有效的 ws/wss 地址");
    }
    if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("ws_url 必须是无凭据、查询参数和片段的 ws/wss 地址；令牌请单独配置 token");
    }
    logger.info("连接外置 OneBot 服务", { event: "snowluma.external" });
    return { wsUrl: settings.ws_url, accessToken: settings.token, stop: async () => {} };
  }

  const mode = settings.qq_mode ?? (settings.qq_id ? "account" : "launch");
  if (mode !== "launch" && mode !== "account") throw new Error("qq_mode 必须为 launch 或 account");
  const validQqId = settings.qq_id !== undefined && /^[1-9]\d{4,9}$/.test(settings.qq_id);
  if ((mode !== "launch" || settings.qq_id !== undefined) && !validQqId) {
    throw new Error("请配置有效的 qq_id；只有 launch 模式允许省略账号并等待用户登录");
  }
  const download = options.download ?? true;
  logger.info(download ? "检查 SnowLuma 安装，缺少发行包时将自动下载" : "检查 SnowLuma 安装", {
    event: "snowluma.ensure",
  });
  await ensureSnowLuma(options.snowlumaDir, {
    download,
    ...(options.repo ? { repo: options.repo } : {}),
    expectedSha256: options.expectedSha256,
    ...(signal ? { signal } : {}),
  });
  signal?.throwIfAborted();
  await ensureSnowLumaConsent(settings, signal);
  signal?.throwIfAborted();
  const credentials = await prepareSnowLumaCredentials(options.runtimeDir, signal);
  signal?.throwIfAborted();
  const qqExecutable = mode === "launch" ? await findQQExecutable(signal) : undefined;
  signal?.throwIfAborted();
  const launchOptions = {
    snowlumaDir: options.snowlumaDir,
    runtimeDir: options.runtimeDir,
    webuiPassword: credentials.password,
    // 单一同意开关同时覆盖 EULA 与隐私政策（SnowLuma 进程要求两个环境变量都存在）。
    acceptEula: settings.accept_agreement,
    acceptPrivacy: settings.accept_agreement,
    env: options.childEnv,
    ...(signal ? { signal } : {}),
  };
  const onWebUiReady = (webuiUrl: string) => {
    options.onWebUiReady?.(webuiUrl);
    logger.info("SnowLuma 管理页面已就绪", { event: "snowluma.webui", url: webuiUrl });
  };
  let instance: Awaited<ReturnType<typeof launchSnowLuma>>;
  try {
    instance = await launchSnowLuma(launchOptions);
  } catch (error) {
    if (
      error instanceof SnowLumaApiError &&
      (error.kind === "authentication" || error.kind === "password-change-required")
    ) {
      throw new Error(
        `SnowLuma 管理凭据与已有运行目录不匹配或需要改密；不会重置已有密码。可通过 ${SNOWLUMA_PASSWORD_ENV} 提供原密码恢复，认证成功后会自动保存。`,
      );
    }
    throw error;
  }
  const checkActive = () => {
    signal?.throwIfAborted();
    instance.signal.throwIfAborted();
  };
  let launched: QQLaunch | undefined;
  const disposeLaunch = () => {
    const owned = launched;
    launched = undefined;
    owned?.dispose();
  };
  let stopPromise: Promise<void> | undefined;
  const stop = () => {
    if (!stopPromise) {
      stopPromise = (async () => {
        try {
          disposeLaunch();
        } finally {
          await instance.stop();
        }
      })();
    }
    return stopPromise;
  };
  try {
    checkActive();
    await credentials.commit();
    checkActive();
    onWebUiReady(instance.webuiUrl);
    if (mode === "launch") {
      launched = await launchQQ({ executable: qqExecutable!, signal: instance.signal, env: options.childEnv });
      logger.info("已启动 QQ，请在 QQ 窗口完成登录", { event: "snowluma.qq.launched", pid: launched.pid });
    } else {
      logger.info("等待识别目标 QQ 账号的进程", { event: "snowluma.qq.wait", qqId: settings.qq_id });
    }
    checkActive();
    const target = await resolveSnowLumaTarget(instance.api, {
      mode,
      ...(settings.qq_id !== undefined ? { qqId: settings.qq_id } : {}),
      ...(launched ? { launch: launched } : {}),
      signal: instance.signal,
      logger,
    });
    checkActive();
    const connection = await connectSnowLumaAccount(instance.api, {
      ...target,
      loginTimeoutMs: SNOWLUMA_LOGIN_TIMEOUT_MS,
      signal: instance.signal,
    });
    checkActive();
    // 一旦接入完成，无需继续跟踪 QQ 进程树；停止宿主也不会结束 QQ。
    disposeLaunch();
    return { ...instance, ...connection, ...target, stop };
  } catch (error) {
    try {
      await stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "SnowLuma 账号接入失败，且未能完成清理");
    }
    throw error;
  }
}
