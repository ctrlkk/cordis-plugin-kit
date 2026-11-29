import { z } from "zod";

export interface Scope {
  mode: "whitelist" | "blacklist";
  ids: string[];
}

const scopeSchema = z.object({
  mode: z.enum(["whitelist", "blacklist"]),
  ids: z.array(z.string().trim().min(1).max(64)).max(1000),
});

const defaultScope: Scope = { mode: "whitelist", ids: [] };

/** 持久化在插件数据目录中的配置；字段名沿用 fatfish config.json 的 snowluma 段。 */
export const configSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["builtin", "external"]),
  /** 单一开关：勾选即视为同时同意 EULA 与隐私政策。 */
  accept_agreement: z.boolean(),
  ws_url: z.string().trim().max(2048),
  token: z.string().trim().max(512),
  qq_mode: z.enum(["launch", "account"]).optional(),
  qq_id: z.string().regex(/^\d+$/).max(16).optional(),
  wake_keywords: z.array(z.string().trim().min(1).max(64)).max(100),
  groups: scopeSchema,
  private_chats: scopeSchema,
  group_members: scopeSchema,
  admins: z.array(z.string().trim().min(1).max(32)).max(200),
  receive_image: z.boolean(),
  receive_video: z.boolean(),
  receive_audio: z.boolean(),
});

export type SnowLumaSettings = z.infer<typeof configSchema>;

export const defaults: SnowLumaSettings = {
  enabled: false,
  mode: "builtin",
  accept_agreement: false,
  ws_url: "",
  token: "",
  wake_keywords: [],
  groups: defaultScope,
  private_chats: defaultScope,
  group_members: { mode: "blacklist", ids: [] },
  admins: [],
  receive_image: true,
  receive_video: false,
  receive_audio: false,
};

/** 页面提交的配置；token 可省略，表示沿用已保存的值。 */
export const inputSchema = configSchema.extend({ token: z.string().trim().max(512).optional() });
export type SnowLumaConfigInput = z.infer<typeof inputSchema>;

/** 合并提交与现有配置：同一连接目标下留空的 token 保持不变。 */
export function mergeConfig(current: SnowLumaSettings, input: SnowLumaConfigInput): SnowLumaSettings {
  const keepToken = input.mode === current.mode && input.ws_url === current.ws_url;
  return {
    ...input,
    token: input.token || (keepToken ? current.token : ""),
    qq_mode: input.qq_mode,
    qq_id: input.qq_id,
  };
}

/** 影响连接的配置项；作用域、关键词与媒体开关可以热更新，不触发重连。 */
export function connectionKey(config: SnowLumaSettings) {
  return JSON.stringify([
    config.enabled,
    config.mode,
    config.ws_url,
    config.token,
    config.qq_mode ?? null,
    config.qq_id ?? null,
    config.accept_agreement,
  ]);
}
