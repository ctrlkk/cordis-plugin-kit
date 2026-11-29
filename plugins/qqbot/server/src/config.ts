import { z } from "zod";

/** 持久化在插件数据目录中的配置；字段名沿用 fatfish config.json 的 qqbot 段。 */
export const configSchema = z.object({
  enabled: z.boolean(),
  app_id: z.string().trim().max(256),
  app_secret: z.string().trim().max(512),
  admins: z.array(z.string().trim().min(1).max(128)).max(200),
});

export type QQBotConfig = z.infer<typeof configSchema>;

export const defaults: QQBotConfig = { enabled: false, app_id: "", app_secret: "", admins: [] };

/** 页面提交的配置；密钥可省略，表示沿用已保存的值。 */
export const inputSchema = configSchema.extend({ app_secret: z.string().trim().max(512).optional() });
export type QQBotConfigInput = z.infer<typeof inputSchema>;

/** 合并提交与现有配置：同一 AppID 下留空的密钥保持不变。 */
export function mergeConfig(current: QQBotConfig, input: QQBotConfigInput): QQBotConfig {
  const app_secret = input.app_secret || (input.app_id === current.app_id ? current.app_secret : "");
  return { enabled: input.enabled, app_id: input.app_id, app_secret, admins: input.admins };
}
