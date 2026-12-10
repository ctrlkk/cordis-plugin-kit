import { once } from "node:events";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import type {} from "@deepseek-ai/dsh-agent-default-model";
import type {} from "@deepseek-ai/dsh-app-boot";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { OneBotClient } from "onebot";
import { DEFAULT_SNOWLUMA_REPO, DEFAULT_SNOWLUMA_VERSION } from "snowluma";
import { openSnowLumaConnection } from "../../server/src/snowluma/snowluma-connection.ts";
import { createChat } from "./chat.ts";
import { Config, readConfig } from "./config.ts";
import { QQ_ID, TOKEN_REF } from "./settings.ts";

export { Config };
export const name = "cordis-onebot";
export const inject = ["llm", "agentDefaultModel", "profileContext", "credentials"];

const archives: Record<string, string> = {
  "win32-x64": "14c6f137196d5f556e6c601a880ee8aa238ffaf4227696848a146209f96d0f31",
  "linux-x64": "ffb2094314dd1e23e4cf01cf83d59ca395b9a249ab0628859685876cf0a322d3",
  "linux-arm64": "f3bc5cdc660fc23701d64e16082aead3159bf24968f7c08cff49933cba7b5753",
};

// Keep the child processes' OS and desktop settings without passing DSH model credentials.
const childEnvironment =
  /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|HOME|LOGNAME|USER|USERNAME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|TEMP|TMP|TMPDIR|LANG|LANGUAGE|LC_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS)$/i;
const logger = {
  info: (message: string) => console.info(`[cordis-onebot] ${message}`),
  warn: (message: string) => console.warn(`[cordis-onebot] ${message}`),
};

export function apply(ctx: Context, config: ReturnType<typeof Config>) {
  let controller: AbortController | undefined;
  let running = Promise.resolve();
  let stopped = false;
  function refresh() {
    if (stopped) return;
    controller?.abort();
    const settings = readConfig(config);
    if (!settings.enabled) return;
    const next = new AbortController();
    controller = next;
    const { signal } = next;
    // Wait for the previous WebSocket and SnowLuma process to release the profile directories.
    running = running
      .then(async () => {
        if (!signal.aborted) await runChannel(ctx, settings, signal);
      })
      .catch((error: unknown) => {
        if (!signal.aborted) {
          console.error(`[cordis-onebot] 启动或运行失败：${error instanceof Error ? error.message : String(error)}`);
        }
      });
  }

  ctx.effect(() => () => {
    stopped = true;
    controller?.abort();
    return running;
  });
  ctx.on("loader/volatile-update", refresh);
  ctx.on("credentials/reference-updated", (ref) => {
    if (ref === TOKEN_REF && config.mode.get() === "external") refresh();
  });
  refresh();
}

async function runChannel(ctx: Context, config: ReturnType<typeof readConfig>, signal: AbortSignal) {
  const builtin = config.mode === "builtin";
  const expectedSha256 = archives[`${process.platform}-${process.arch}`];
  if (builtin && !config.accept_agreement) {
    const tag = encodeURIComponent(DEFAULT_SNOWLUMA_VERSION);
    throw new Error(
      `请先阅读 ${DEFAULT_SNOWLUMA_REPO}/blob/${tag}/EULA.md 和 ${DEFAULT_SNOWLUMA_REPO}/blob/${tag}/PRIVACY.md，再设置 accept_agreement: true。`,
    );
  }
  if (builtin && !expectedSha256) throw new Error("此平台不支持内置 SnowLuma，可切换到外置 OneBot");
  const dataDir = join(ctx.profileContext.dir, "cordis-onebot");
  const snowlumaDir = join(dataDir, "snowluma", DEFAULT_SNOWLUMA_VERSION);
  if (builtin && !config.download_snowluma) {
    logger.info(`内置 SnowLuma 使用手动安装的发行包：${snowlumaDir}`);
  }
  const token = builtin ? "" : ((await ctx.credentials.resolve(credentialRef(TOKEN_REF)))?.value.trim() ?? "");
  const connection = await openSnowLumaConnection(
    {
      mode: config.mode,
      accept_agreement: config.accept_agreement,
      qq_mode: "launch",
      qq_id: config.qq_id || undefined,
      ws_url: config.ws_url,
      token,
    },
    {
      snowlumaDir,
      runtimeDir: join(dataDir, "runtime"),
      download: builtin && config.download_snowluma,
      expectedSha256,
      childEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => childEnvironment.test(key))),
      onWebUiReady: (url) => logger.info(`SnowLuma 管理地址：${url}`),
      logger,
      signal,
    },
  );
  const client = new OneBotClient({
    url: connection.wsUrl,
    accessToken: connection.accessToken,
    reconnect: true,
  });
  const onMessage = createChat(ctx, config.private_chats, config.groups);
  let socket = new AbortController();
  let selfId: string | undefined;
  client.onClose(() => {
    selfId = undefined;
    socket.abort();
  });
  client.onNotice("bot_offline", () => {
    selfId = undefined;
    socket.abort();
    logger.warn("OneBot QQ 账号已下线");
  });
  client.onOpen(async () => {
    socket = new AbortController();
    const active = AbortSignal.any([signal, socket.signal]);
    try {
      const login = await client.getLoginInfo({ signal: active });
      active.throwIfAborted();
      const account = String(login.user_id);
      const expectedAccount = connection.qqId || config.qq_id || account;
      if (!QQ_ID.test(account) || account !== expectedAccount) {
        client.close();
        logger.warn("OneBot 登录账号与配置不一致，已断开连接");
        return;
      }
      selfId = account;
      logger.info("OneBot 已连接，等待 QQ 消息");
    } catch {
      if (!active.aborted) logger.warn("未能确认 OneBot 的登录账号，请检查网关并重启插件");
    }
  });
  client.onMessage((event, eventCtx) => {
    if (selfId) onMessage(event, eventCtx, selfId, AbortSignal.any([signal, socket.signal]));
  });

  try {
    signal.throwIfAborted();
    void client.connect().catch(() => {
      if (!signal.aborted) logger.warn("OneBot WebSocket 暂未连通，将尝试重连");
    });
    const shutdown = once(signal, "abort");
    if (connection.exited) {
      await Promise.race([
        shutdown,
        connection.exited.then(() => {
          if (!signal.aborted) throw new Error("SnowLuma 工作进程已退出");
        }),
      ]);
    } else {
      await shutdown;
    }
  } finally {
    socket.abort();
    client.close();
    await connection.stop();
  }
}
