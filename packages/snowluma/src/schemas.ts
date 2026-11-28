import { z } from "zod";

export const ProcessSchema = z.object({
  pid: z.number().int().positive(),
  name: z.string(),
  path: z.string(),
  injected: z.boolean(),
  connected: z.boolean(),
  loggedIn: z.boolean(),
  uin: z.string(),
  status: z.enum(["available", "loading", "connecting", "loaded", "online", "error", "disconnected"]),
  error: z.string(),
  method: z.string(),
  account: z.object({ uin: z.string(), nickname: z.string() }).nullable(),
});

const NetworkBaseSchema = z.object({
  name: z.string().trim().min(1),
  enabled: z.boolean().optional(),
  accessToken: z.string().optional(),
  messageFormat: z.enum(["array", "string"]),
  reportSelfMessage: z.boolean(),
});

const ServerSchema = NetworkBaseSchema.extend({
  host: z.string().optional(),
  port: z.number().int().min(1).max(65535),
  path: z.string().optional(),
});

export const WsServerSchema = ServerSchema.extend({
  role: z.enum(["Api", "Event", "Universal"]).optional(),
});

export const OneBotConfigSchema = z.looseObject({
  networks: z.looseObject({
    httpServers: z.array(z.looseObject({ ...ServerSchema.shape, enableWebSocket: z.boolean().optional() })),
    httpClients: z.array(
      z.looseObject({ ...NetworkBaseSchema.shape, url: z.string(), timeoutMs: z.number().optional() }),
    ),
    wsServers: z.array(z.looseObject(WsServerSchema.shape)),
    wsClients: z.array(
      z.looseObject({
        ...NetworkBaseSchema.shape,
        url: z.string(),
        role: z.enum(["Api", "Event", "Universal"]).optional(),
        reconnectIntervalMs: z.number().optional(),
      }),
    ),
  }),
  statusCommand: z.looseObject({
    enabled: z.boolean(),
    swallow: z.boolean(),
    cooldownSeconds: z.number().int().nonnegative(),
    trigger: z.string().min(1),
  }),
  historySync: z.looseObject({ enabled: z.boolean() }),
  notifications: z.object({ channelIds: z.array(z.string()) }).optional(),
});

export const AdapterSchema = z.looseObject({
  name: z.string(),
  kind: z.enum(["httpServer", "httpClient", "wsServer", "wsClient"]),
  status: z.enum(["ok", "warn", "down", "disabled", "degraded"]),
});

export const AccountConnectionsSchema = z.looseObject({
  uin: z.string(),
  nickname: z.string(),
  adapters: z.array(AdapterSchema),
});

export const ConfigApplyResultSchema = z.looseObject({
  success: z.literal(true),
  saved: z.boolean(),
  applied: z.boolean(),
  online: z.boolean(),
  errors: z.array(z.unknown()),
});

export type SnowLumaProcess = z.infer<typeof ProcessSchema>;
export type SnowLumaOneBotConfig = z.infer<typeof OneBotConfigSchema>;
export type SnowLumaConnections = z.infer<typeof AccountConnectionsSchema>;
export type SnowLumaConfigApplyResult = z.infer<typeof ConfigApplyResultSchema>;
