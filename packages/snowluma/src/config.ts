import { randomBytes } from "node:crypto";
import { OneBotConfigSchema, type SnowLumaOneBotConfig, WsServerSchema } from "./schemas.ts";

export function createEmptyOneBotConfig(): SnowLumaOneBotConfig {
  return {
    networks: { httpServers: [], httpClients: [], wsServers: [], wsClients: [] },
    statusCommand: { enabled: false, swallow: false, cooldownSeconds: 5, trigger: "#sl" },
    historySync: { enabled: false },
    notifications: { channelIds: [] },
  };
}

export interface SnowLumaWebSocketOptions {
  port: number;
  /** 不提供时生成随机令牌；不允许显式传入空令牌。 */
  accessToken?: string;
  name?: string;
}

/** 只更新 FatFish 的 WS 节点，保留宿主已有的其他节点和未知配置字段。 */
export function configureOneBotWebSocket(config: SnowLumaOneBotConfig, options: SnowLumaWebSocketOptions) {
  const accessToken = options.accessToken ?? randomBytes(32).toString("base64url");
  if (accessToken.length < 16 || !accessToken.trim()) throw new Error("OneBot accessToken 至少需要 16 个字符");
  const server = WsServerSchema.parse({
    name: options.name ?? "fatfish-ws",
    enabled: true,
    host: "127.0.0.1",
    port: options.port,
    path: "/",
    role: "Universal",
    accessToken,
    messageFormat: "array",
    reportSelfMessage: false,
  });
  const next = structuredClone(OneBotConfigSchema.parse(config));
  for (const kind of ["httpServers", "httpClients", "wsClients"] as const) {
    if (next.networks[kind].some((entry) => entry.name === server.name)) {
      throw new Error(`OneBot 节点名称已被 ${kind} 使用: ${server.name}`);
    }
  }
  const index = next.networks.wsServers.findIndex((entry) => entry.name === server.name);
  if (index < 0) next.networks.wsServers.push(server);
  else next.networks.wsServers[index] = { ...next.networks.wsServers[index], ...server };
  return { config: next, wsUrl: `ws://127.0.0.1:${server.port}/`, accessToken, name: server.name };
}
