import { z } from "zod";

/** 持久化在插件数据目录中的配置；字段名沿用 fatfish config.json 的 weixin 段。 */
export const configSchema = z.object({
  enabled: z.boolean(),
  account_id: z.string().trim().max(256),
  token: z.string().trim().max(4096),
  admins: z.array(z.string().trim().min(1).max(128)).max(200),
});

export type WeixinConfig = z.infer<typeof configSchema>;

export const defaults: WeixinConfig = { enabled: false, account_id: "", token: "", admins: [] };

/** 页面提交的配置；token 可省略，表示沿用已保存的值。 */
export const inputSchema = configSchema.extend({ token: z.string().trim().max(4096).optional() });
export type WeixinConfigInput = z.infer<typeof inputSchema>;

/** 合并提交与现有配置：同一账号下留空的 token 保持不变。 */
export function mergeConfig(current: WeixinConfig, input: WeixinConfigInput): WeixinConfig {
  const token = input.token || (input.account_id === current.account_id ? current.token : "");
  return { enabled: input.enabled, account_id: input.account_id, token, admins: input.admins };
}
